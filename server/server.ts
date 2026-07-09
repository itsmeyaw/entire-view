/**
 * HTTP API + static host — SEAM 2.
 *
 * A Bun server that:
 *   - serves `GET /api/snapshot` -> `readSnapshot(repoDir)` as JSON,
 *   - returns 404 JSON for any other `/api/*` route (reserved for #4+),
 *   - serves the built React app (`dist/`) for everything else, falling back
 *     to `index.html` so client-side routes deep-link correctly.
 *
 * Binds to 127.0.0.1 (localhost only) so session data is never exposed on the
 * network. `createServer` accepts `port: 0` to grab an ephemeral port, which
 * lets tests run many servers concurrently; it returns the resolved URL.
 *
 * ---------------------------------------------------------------------------
 * #7 live: adds `GET /api/events`, a Server-Sent Events (SSE) stream. See
 * `startEventStream` below for the event contract (the frontend's source of
 * truth). It reuses ONE shared change stream (`server/watch.ts`) across all
 * connected clients, so watchers/polling are set up once regardless of tab
 * count. The stream is READ-ONLY like the rest of the reader.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";
import { readSnapshot, resolveRepoRoot } from "@/server/reader";
import { readBranchDetail } from "@/server/reader/branch-detail";
import { readLandingCommit } from "@/server/reader/git-context";
import { readSessionTranscript } from "@/server/reader/sessions";
import { createChangeStream, type ChangeStream } from "@/server/watch";
import { buildEditorCommand, resolveRepoFile } from "@/server/open-file";

/** Options for {@link createServer}. */
export interface CreateServerOptions {
  /** Directory inside the git repository whose snapshot is served. */
  repoDir: string;
  /**
   * TCP port to bind. Use `0` for an OS-assigned ephemeral port (recommended
   * for tests). Defaults to `0`.
   */
  port?: number;
  /**
   * Directory of built frontend assets to serve. Defaults to `dist/` next to
   * the repo root; if that has no `index.html` (e.g. before a build, in
   * tests), falls back to the repo-root `index.html` template.
   */
  webRoot?: string;
  /**
   * #7 live: poll interval (ms) for the `/api/events` change stream (checkpoints
   * ref + HEAD + sessions-dir fingerprint). Defaults to ~1s per the AC; tests
   * pass a small value for speed.
   */
  pollMs?: number;
  /**
   * #9 — injectable editor launcher for `POST /api/open-file`. Defaults to a
   * real detached `Bun.spawn`. Tests inject a spy so no editor actually opens,
   * and can then assert the exact argv that WOULD be spawned. The launcher only
   * spawns a process on an already-existing repo file; it never writes git or
   * `entire` state.
   */
  spawnEditor?: (argv: string[]) => void;
  /**
   * #9 — environment used to resolve the editor command (`$VISUAL`/`$EDITOR`).
   * Defaults to `process.env`. Injectable so tests are deterministic.
   */
  editorEnv?: Record<string, string | undefined>;
}

/** A running entire-view server plus its resolved bind info. */
export interface EntireViewServer {
  /** The underlying Bun server. */
  readonly raw: Server<unknown>;
  /** Bound hostname, always "127.0.0.1". */
  readonly hostname: string;
  /** Resolved TCP port (concrete even when `port: 0` was requested). */
  readonly port: number;
  /** Fully-resolved base URL, e.g. "http://127.0.0.1:53821/". */
  readonly url: string;
  /** Stop the server. */
  stop(): void;
}

const HOSTNAME = "127.0.0.1";

/** Repo root = parent of this `server/` directory. */
const REPO_ROOT = join(import.meta.dir, "..");

function resolveWebRoot(explicit?: string): string {
  if (explicit) return explicit;
  const distDir = join(REPO_ROOT, "dist");
  if (existsSync(join(distDir, "index.html"))) return distDir;
  // Pre-build / test fallback: the Vite template index.html at the repo root.
  return REPO_ROOT;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/**
 * Create and start an entire-view server bound to localhost.
 *
 * @returns the running server plus its resolved hostname/port/url.
 */
export function createServer(options: CreateServerOptions): EntireViewServer {
  const { repoDir, port = 0, pollMs } = options;
  const webRoot = resolveWebRoot(options.webRoot);
  const indexHtml = join(webRoot, "index.html");
  // #9 — editor launch is injectable; the default fire-and-forgets a detached
  // process so the request doesn't block on the editor. It NEVER touches git or
  // `entire` state — only launches an editor on an already-validated repo file.
  const spawnEditor =
    options.spawnEditor ??
    ((argv: string[]) => {
      Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
    });
  const editorEnv = options.editorEnv ?? process.env;

  // #7 live: a SINGLE change stream shared by every SSE client. Created lazily
  // on the first `/api/events` connection so a server that never streams pays
  // no watcher cost, and torn down in `stop()`.
  let changeStream: ChangeStream | undefined;
  function getChangeStream(): ChangeStream {
    if (changeStream === undefined) {
      changeStream = createChangeStream({ repoDir, pollMs });
    }
    return changeStream;
  }

  const raw = Bun.serve({
    hostname: HOSTNAME,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const pathname = url.pathname;

      if (pathname === "/api/snapshot") {
        const snapshot = await readSnapshot(repoDir);
        return jsonResponse(snapshot);
      }

      // #7 live: `GET /api/events` — Server-Sent Events stream.
      if (pathname === "/api/events") {
        return startEventStream(repoDir, getChangeStream(), req.signal);
      }

      // #4 branch detail: `GET /api/branch/:branch`. The branch segment is
      // URL-encoded (branches contain slashes), so decode the raw pathname
      // remainder rather than URL's already-split segments. Fail-soft: the
      // reader never throws for entire-format problems, so a successful repo
      // read always yields a valid BranchDetail.
      if (pathname.startsWith("/api/branch/")) {
        const encoded = pathname.slice("/api/branch/".length);
        const branch = decodeURIComponent(encoded);
        if (branch.length === 0) {
          return jsonResponse({ error: "missing branch" }, 400);
        }
        const detail = await readBranchDetail(repoDir, branch);
        return jsonResponse(detail);
      }

      // #5: session transcript. Address is (checkpointId, index) — the numbered
      // session shard under a committed checkpoint. The reader is fail-soft, so
      // an unknown checkpoint returns an empty transcript + warnings (200), not
      // an error; only a malformed index is a 400.
      const sessionMatch = /^\/api\/session\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (sessionMatch) {
        const checkpointId = decodeURIComponent(sessionMatch[1]);
        const index = Number.parseInt(sessionMatch[2], 10);
        if (!Number.isInteger(index) || index < 0) {
          return jsonResponse(
            { error: "invalid session index", index: sessionMatch[2] },
            400,
          );
        }
        const repoRoot = (await resolveRepoRoot(repoDir)) ?? repoDir;
        const transcript = await readSessionTranscript(
          repoRoot,
          checkpointId,
          index,
        );
        return jsonResponse(transcript);
      }

      // #6: landing commit + diffs for a checkpoint (git-as-context). The
      // checkpoint id is URL-encoded. The reader is fail-soft and resolves the
      // user commit whose `Entire-Checkpoint` trailer matches; when none does,
      // there is genuinely no landing commit for this checkpoint => 404 JSON.
      const commitMatch = /^\/api\/commit\/([^/]+)$/.exec(pathname);
      if (commitMatch) {
        const checkpointId = decodeURIComponent(commitMatch[1]);
        const repoRoot = (await resolveRepoRoot(repoDir)) ?? repoDir;
        const landing = await readLandingCommit(repoRoot, checkpointId);
        if (landing === undefined) {
          return jsonResponse(
            { error: "no landing commit", checkpointId },
            404,
          );
        }
        return jsonResponse(landing);
      }

      // #9 — safe convenience: open a touched file in the user's editor.
      // POST /api/open-file with `{ path }` (repo-relative or absolute). The
      // handler ONLY reads (stat) + launches an editor — it never writes git
      // refs, `.git/entire-sessions/`, or checkpoints, so it cannot mutate git
      // or `entire` state or race a live agent. The path is validated to be an
      // existing file inside the repo (no traversal escape) before launching.
      if (pathname === "/api/open-file") {
        if (req.method !== "POST") {
          return jsonResponse(
            { error: "method not allowed", allow: "POST" },
            405,
          );
        }
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return jsonResponse({ error: "invalid JSON body" }, 400);
        }
        const requested =
          typeof body === "object" && body !== null
            ? (body as { path?: unknown }).path
            : undefined;
        if (typeof requested !== "string") {
          return jsonResponse({ error: "missing 'path' string" }, 400);
        }
        const repoRoot = (await resolveRepoRoot(repoDir)) ?? repoDir;
        const resolved = await resolveRepoFile(repoRoot, requested);
        if (!resolved.ok) {
          return jsonResponse({ error: resolved.error }, 400);
        }
        const argv = buildEditorCommand(editorEnv, resolved.path);
        spawnEditor(argv);
        return jsonResponse({ ok: true, path: resolved.path });
      }

      // Reserved API namespace — anything else under /api is a real 404.
      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "not found", path: pathname }, 404);
      }

      // Static asset serving. Never allow path traversal outside webRoot.
      if (pathname !== "/") {
        const filePath = join(webRoot, pathname);
        if (filePath.startsWith(webRoot)) {
          const file = Bun.file(filePath);
          if (await file.exists()) {
            return new Response(file);
          }
        }
      }

      // SPA fallback: serve index.html for "/" and unknown client routes.
      return new Response(Bun.file(indexHtml), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  const resolvedPort = raw.port ?? port;
  return {
    raw,
    hostname: HOSTNAME,
    port: resolvedPort,
    url: `http://${HOSTNAME}:${resolvedPort}/`,
    stop: () => {
      // Tear down the shared change stream (watchers + poll timer) before the
      // HTTP server so no orphaned timers/watchers survive the server.
      changeStream?.close();
      changeStream = undefined;
      raw.stop();
    },
  };
}

/**
 * #7 live — SSE EVENT CONTRACT (the frontend's source of truth).
 *
 * `GET /api/events` responds `text/event-stream` and pushes named events:
 *
 *   event: snapshot
 *   data: <DomainSnapshot as JSON>
 *
 *     A full, fresh {@link DomainSnapshot} — sent ONCE immediately on connect
 *     (so a client needs no separate `/api/snapshot` fetch) and again after
 *     EVERY detected change (a live session file write, a checkpoints-ref move,
 *     or a HEAD move). The client replaces its snapshot state wholesale; lanes
 *     re-render with live/idle/committed status + live progress, new checkpoints
 *     appear, and an open transcript can re-fetch to follow new turns.
 *
 *   event: ping
 *   data: {}
 *
 *     A periodic keep-alive comment-substitute so proxies don't idle-close the
 *     connection. Clients ignore it.
 *
 * Rationale for "whole snapshot per change" over granular diffs: the snapshot
 * is small (lane summaries only; transcripts are fetched lazily) and the reader
 * is fail-soft + debounced, so re-reading on each debounced change is simple and
 * robust. Granular `lane-updated`/`checkpoint`/`transcript` events remain a
 * future refinement layered on this same route.
 *
 * Reconnect: SSE clients (browser `EventSource`) auto-reconnect on drop; each
 * reconnect re-receives a fresh `snapshot` event, so no server-side cursor is
 * needed. The stream ends when the client disconnects (`req.signal` aborts).
 */
function startEventStream(
  repoDir: string,
  changeStream: ChangeStream,
  signal: AbortSignal,
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let pingTimer: ReturnType<typeof setInterval> | undefined;
      let unsubscribe: (() => void) | undefined;

      const send = (event: string, data: unknown): void => {
        if (closed) return;
        try {
          const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          // Controller already closed (client gone) — stop pushing.
          cleanup();
        }
      };

      const pushSnapshot = async (): Promise<void> => {
        try {
          const snapshot = await readSnapshot(repoDir);
          send("snapshot", snapshot);
        } catch {
          // readSnapshot only throws for not-a-git-repo, which can't happen for
          // a server bound to a repo; ignore defensively rather than kill the
          // stream.
        }
      };

      const cleanup = (): void => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        if (pingTimer !== undefined) clearInterval(pingTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      // 1) Initial snapshot so the client renders immediately on connect.
      void pushSnapshot();

      // 2) On every debounced change, push a fresh snapshot.
      unsubscribe = changeStream.subscribe(() => {
        void pushSnapshot();
      });

      // 3) Keep-alive pings.
      pingTimer = setInterval(() => send("ping", {}), 15000);

      // 4) End the stream when the client disconnects.
      if (signal.aborted) {
        cleanup();
      } else {
        signal.addEventListener("abort", cleanup, { once: true });
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
