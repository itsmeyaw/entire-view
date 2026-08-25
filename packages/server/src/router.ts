/**
 * The tRPC `AppRouter` — the single client/server contract (SEAM 2).
 *
 * Replaces the hand-written REST routes + SSE stream (see ADR 0003). Each
 * procedure is a thin, fail-soft wrapper over a reader (SEAM 1); output types
 * flow to the client purely by inference (`import type { AppRouter }`), so the
 * hand-written domain contract in `@entire-view/lib` is the source of truth for
 * SHAPES and this router is the source of truth for the RPC surface.
 *
 * Zod validates INPUTS only (the few small arguments). Outputs are the readers'
 * return types — not re-validated at runtime, matching the reader's fail-soft
 * philosophy (it already degrades unfamiliar data into `warnings`).
 *
 * Endpoints:
 *   snapshot      query        -> DomainSnapshot        (whole-repo view)
 *   branch        query        -> BranchDetail          (master–detail panel)
 *   session       query        -> Transcript            (chat-style transcript)
 *   landingCommit query        -> LandingCommit | null  (null = none, not error)
 *   openFile      mutation     -> { path }              (safe convenience #9)
 *   onSnapshot    subscription -> DomainSnapshot        (live updates, was SSE)
 */

import { z } from "zod";
import { publicProcedure, router } from "./trpc";
import { readSnapshot, resolveRepoRoot } from "./reader";
import { readBranchDetail } from "./reader/branch-detail";
import { readLandingCommit } from "./reader/git-context";
import { readSessionTranscript } from "./reader/sessions";
import { readLogicalSessions, readProject } from "./reader/project-sessions";
import { readDiagnostics } from "./reader/diagnostics";
import { readCanonicalSession } from "./reader/canonical-session";
import { createChangeStream } from "./watch";
import { buildEditorCommand, resolveRepoFile } from "./open-file";

export const appRouter = router({
  /** The one local Project served by this process; repository switching is absent by design. */
  project: publicProcedure.query(async ({ ctx }) => {
    const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
    return readProject(repoRoot);
  }),

  /** Bounded repository-wide logical Session index. */
  sessions: publicProcedure
    .input(z.object({
      limit: z.number().int().min(1).max(200).default(100),
      cursor: z.string().min(1).optional(),
      search: z.string().trim().min(1).max(500).optional(),
      branches: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
      agents: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
      models: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    }).optional())
    .query(async ({ ctx, input }) => {
      const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
      return readLogicalSessions(repoRoot, input);
    }),

  /** Technical context for the Info diagnostics drawer. */
  diagnostics: publicProcedure.query(async ({ ctx }) => {
    const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
    const sessions = await readLogicalSessions(repoRoot, 1);
    return readDiagnostics(repoRoot, sessions.warnings);
  }),

  /** One scoped, revisioned project stream; pages never open their own watcher. */
  onProjectChange: publicProcedure.subscription(async function* ({ ctx, signal }) {
    const stream = createChangeStream({ repoDir: ctx.repoDir });
    let resolveNext: (() => void) | undefined;
    let pending = new Promise<void>((resolve) => { resolveNext = resolve; });
    const events: import("./watch").ChangeEvent[] = [];
    const unsubscribe = stream.subscribe((event) => {
      events.push(event);
      resolveNext?.();
      pending = new Promise<void>((resolve) => { resolveNext = resolve; });
    });
    try {
      while (!signal?.aborted) {
        await pending;
        if (signal?.aborted) break;
        yield events.shift()!;
      }
    } finally { unsubscribe(); stream.close(); }
  }),

  /** Canonical committed logical Session, addressed by its repository-wide raw ID. */
  canonicalSession: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
      return (await readCanonicalSession(repoRoot, input.sessionId)) ?? null;
    }),

  /** The current whole-repo snapshot (was `GET /api/snapshot`). */
  snapshot: publicProcedure.query(({ ctx }) => readSnapshot(ctx.repoDir)),

  /** Branch-detail payload for the master–detail panel (was `/api/branch/:b`). */
  branch: publicProcedure
    .input(z.object({ branch: z.string().min(1) }))
    .query(({ ctx, input }) => readBranchDetail(ctx.repoDir, input.branch)),

  /**
   * A session's chat-style transcript, addressed by (checkpointId, index)
   * (was `/api/session/:checkpointId/:index`). Fail-soft: an unknown checkpoint
   * resolves to an empty transcript + warnings, never an error.
   */
  session: publicProcedure
    .input(
      z.object({
        checkpointId: z.string().min(1),
        index: z.number().int().nonnegative(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
      return readSessionTranscript(repoRoot, input.checkpointId, input.index);
    }),

  /**
   * A checkpoint's landing commit (was `/api/commit/:checkpointId`). Returns
   * `null` when no matching commit exists — a normal fail-soft outcome, not an
   * error (ADR 0003), mirroring the reader's `undefined`.
   */
  landingCommit: publicProcedure
    .input(z.object({ checkpointId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
      const landing = await readLandingCommit(repoRoot, input.checkpointId);
      return landing ?? null;
    }),

  /**
   * Open a touched file in the user's editor (was `POST /api/open-file`). The
   * ONLY mutation-shaped procedure, but it still never writes git/`entire`
   * state — it validates the path is inside the repo, then launches an editor.
   * Throws (rejects the mutation) when the path escapes the repo or is missing.
   */
  openFile: publicProcedure
    .input(z.object({ path: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const repoRoot = (await resolveRepoRoot(ctx.repoDir)) ?? ctx.repoDir;
      const resolved = await resolveRepoFile(repoRoot, input.path);
      if (!resolved.ok) {
        throw new Error(resolved.error);
      }
      const argv = buildEditorCommand(ctx.editorEnv, resolved.path);
      ctx.spawnEditor(argv);
      return { path: resolved.path };
    }),

  /**
   * Live snapshot stream (was the `/api/events` SSE stream). An async generator
   * that yields a fresh `DomainSnapshot` immediately on connect and again after
   * every debounced change (live-session write, checkpoints-ref move, HEAD
   * move). tRPC serves this over SSE via `httpSubscriptionLink`; the client
   * replaces its snapshot state on each yield. READ-ONLY like the rest.
   *
   * The change stream is created per-subscription and torn down when the
   * generator is disposed (client disconnect / unsubscribe), so a server with
   * no live subscribers pays no watcher cost.
   */
  onSnapshot: publicProcedure.subscription(async function* ({ ctx, signal }) {
    // Emit immediately so the client renders on connect without a separate
    // snapshot query.
    yield await readSnapshot(ctx.repoDir);

    const stream = createChangeStream({ repoDir: ctx.repoDir });
    // Bridge the callback-based change stream into an async iterator: each
    // debounced change resolves the pending waiter, which re-reads + yields.
    let resolveNext: (() => void) | undefined;
    let pending = new Promise<void>((r) => {
      resolveNext = r;
    });
    const unsubscribe = stream.subscribe(() => {
      resolveNext?.();
      pending = new Promise<void>((r) => {
        resolveNext = r;
      });
    });

    try {
      while (!signal?.aborted) {
        await pending;
        if (signal?.aborted) break;
        yield await readSnapshot(ctx.repoDir);
      }
    } finally {
      unsubscribe();
      stream.close();
    }
  }),
});

/** The router TYPE the frontend imports (type-only) for end-to-end inference. */
export type AppRouter = typeof appRouter;
