/**
 * Frontend API client for the entire-view server (Seam 2 consumer).
 *
 * Thin wrapper over `fetch`. Kept separate from the components so it can be
 * swapped/mocked in tests (the Dashboard takes a `fetchSnapshot` prop).
 */

import type { BranchDetail, DomainSnapshot } from "@/shared/snapshot";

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
