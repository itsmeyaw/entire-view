/**
 * Frontend API client (SEAM 2 consumer) — thin wrappers over the tRPC client.
 *
 * These keep the SAME function signatures the components inject as defaults, so
 * swapping REST+fetch for tRPC (ADR 0003) touched no component. Each function
 * delegates to `trpc` (lib/trpc.ts); the only translation is `landingCommit`,
 * which maps the router's `null` (fail-soft "no landing commit") back to the
 * `undefined` this client has always returned.
 *
 * Tests still inject fakes with these signatures — no network, no tRPC client.
 */

import type {
  BranchDetail,
  CanonicalSession,
  DomainSnapshot,
  LandingCommit,
  LogicalSession,
  Project,
  ProjectDiagnostics,
  Transcript,
} from "@entire-view/lib";
import { trpc } from "./trpc";

/** Fetch the current domain snapshot (tRPC `snapshot` query). */
export async function fetchSnapshot(): Promise<DomainSnapshot> {
  return trpc.snapshot.query();
}

export async function fetchProject(): Promise<Project> {
  return trpc.project.query();
}

export async function fetchDiagnostics(): Promise<ProjectDiagnostics> {
  return trpc.diagnostics.query();
}

export type LogicalSessionsRequest = {
  cursor?: string;
  search?: string;
  branches?: string[];
  agents?: string[];
  models?: string[];
};

export async function fetchLogicalSessions(input: LogicalSessionsRequest = {}): Promise<{
  sessions: LogicalSession[];
  warnings: string[];
  nextCursor?: string;
}> {
  return trpc.sessions.query({ limit: 100, ...input });
}

/** Fetch one committed logical Session by its stable repository-wide ID. */
export async function fetchCanonicalSession(sessionId: string): Promise<CanonicalSession | undefined> {
  return (await trpc.canonicalSession.query({ sessionId })) ?? undefined;
}

/** Fetch the branch-detail payload (tRPC `branch` query). */
export async function fetchBranchDetail(branch: string): Promise<BranchDetail> {
  return trpc.branch.query({ branch });
}

/**
 * Fetch a session's chat-style {@link Transcript} (tRPC `session` query).
 * Fail-soft server-side: a missing/unparseable session resolves to an empty
 * transcript with warnings, not an error.
 */
export async function fetchSessionTranscript(
  checkpointId: string,
  index: number,
): Promise<Transcript> {
  return trpc.session.query({ checkpointId, index });
}

/**
 * Fetch a checkpoint's {@link LandingCommit} (tRPC `landingCommit` query).
 * Resolves to `undefined` when the server reports no landing commit (the router
 * returns `null`) — a normal fail-soft outcome, preserved from the REST client.
 */
export async function fetchLandingCommit(
  checkpointId: string,
): Promise<LandingCommit | undefined> {
  const landing = await trpc.landingCommit.query({ checkpointId });
  return landing ?? undefined;
}

/**
 * Ask the server to open a touched file in the user's editor (tRPC `openFile`
 * mutation). The browser can't launch an editor itself, so this delegates to
 * the server, which validates the path is inside the repo and spawns
 * `$VISUAL`/`$EDITOR`. Read-only w.r.t. git/`entire` state. Rejects if the
 * server rejects the path.
 *
 * @param path repo-relative (or absolute-in-repo) file path to open.
 */
export async function openFileInEditor(path: string): Promise<void> {
  await trpc.openFile.mutate({ path });
}
