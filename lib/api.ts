/**
 * Frontend API client for the entire-view server (Seam 2 consumer).
 *
 * Thin wrapper over `fetch`. Kept separate from the components so it can be
 * swapped/mocked in tests (the Dashboard takes a `fetchSnapshot` prop).
 */

import type {
  BranchDetail,
  DomainSnapshot,
  LandingCommit,
  Transcript,
} from "@/shared/snapshot";

/** Fetch the current domain snapshot from `GET /api/snapshot`. */
export async function fetchSnapshot(): Promise<DomainSnapshot> {
  const res = await fetch("/api/snapshot");
  if (!res.ok) {
    throw new Error(`snapshot request failed: ${res.status}`);
  }
  return (await res.json()) as DomainSnapshot;
}

/**
 * Fetch the branch-detail payload from `GET /api/branch/:branch` (#4). The
 * branch name is URL-encoded so names containing slashes (e.g. "feature/x")
 * address the single `:branch` segment correctly.
 */
export async function fetchBranchDetail(
  branch: string,
): Promise<BranchDetail> {
  const res = await fetch(`/api/branch/${encodeURIComponent(branch)}`);
  if (!res.ok) {
    throw new Error(`branch detail request failed: ${res.status}`);
  }
  return (await res.json()) as BranchDetail;
}

/**
 * The API path for a session transcript, addressed by (checkpointId, index).
 * The checkpoint id is URL-encoded so ids containing `/` (none today, but safe)
 * never break the route.
 */
export function sessionTranscriptUrl(
  checkpointId: string,
  index: number,
): string {
  return `/api/session/${encodeURIComponent(checkpointId)}/${index}`;
}

/**
 * Fetch a session's chat-style {@link Transcript} from
 * `GET /api/session/:checkpointId/:index`. The server is fail-soft, so a
 * missing/unparseable session resolves to an empty transcript with warnings
 * (still a 200); only transport/HTTP errors reject.
 */
export async function fetchSessionTranscript(
  checkpointId: string,
  index: number,
): Promise<Transcript> {
  const res = await fetch(sessionTranscriptUrl(checkpointId, index));
  if (!res.ok) {
    throw new Error(`session transcript request failed: ${res.status}`);
  }
  return (await res.json()) as Transcript;
}

/* ==========================================================================
 * #6 — landing commit + diffs (git-as-context). Additive block.
 * ======================================================================== */

/**
 * The API path for a checkpoint's landing commit, addressed by checkpoint id.
 * The id is URL-encoded so ids containing `/` never break the route.
 */
export function landingCommitUrl(checkpointId: string): string {
  return `/api/commit/${encodeURIComponent(checkpointId)}`;
}

/**
 * Fetch a checkpoint's {@link LandingCommit} from `GET /api/commit/:checkpointId`
 * (#6). Resolves to `undefined` when the server reports no landing commit (404)
 * — that is a normal fail-soft outcome, not an error; only other transport/HTTP
 * failures reject.
 */
export async function fetchLandingCommit(
  checkpointId: string,
): Promise<LandingCommit | undefined> {
  const res = await fetch(landingCommitUrl(checkpointId));
  if (res.status === 404) return undefined;
  if (!res.ok) {
    throw new Error(`landing commit request failed: ${res.status}`);
  }
  return (await res.json()) as LandingCommit;
}

/* ==========================================================================
 * #9 — safe conveniences (client side of the open-file server action).
 * ========================================================================== */

/**
 * Ask the server to open a touched file in the user's editor
 * (`POST /api/open-file`). The browser can't launch an editor itself, so this
 * delegates to the server, which validates the path is inside the repo and
 * spawns `$VISUAL`/`$EDITOR`. Read-only w.r.t. git/`entire` state — it only
 * launches an editor. Rejects if the server rejects the path (non-2xx).
 *
 * @param path repo-relative (or absolute-in-repo) file path to open.
 */
export async function openFileInEditor(path: string): Promise<void> {
  const res = await fetch("/api/open-file", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    throw new Error(`open-file request failed: ${res.status}`);
  }
}
