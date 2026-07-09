/**
 * Lane discovery + ordering (Seam 1 internals).
 *
 * This module holds the pure lane-shaping logic used by `readSnapshot`:
 *   - `sortLanes`: the canonical lane ordering (live-first, then by recent
 *     activity). Kept pure and side-effect free so #7 can make it live-aware
 *     simply by setting `Lane.status = "live"` — the ordering already honors it.
 *
 * The git/`entire` I/O that BUILDS lanes lives in `discovery.ts`; this file is
 * intentionally free of `bun:*`/`node:*` imports so the ordering is trivial to
 * unit-test and reuse.
 */

import type { Lane } from "@/shared/snapshot";

/** A lane is "live" when its status has been promoted to `"live"` (#7). */
function isLive(lane: Lane): boolean {
  return lane.status === "live";
}

/**
 * The epoch (ms) of a lane's most recent activity, or `-Infinity` when the
 * lane has no parseable checkpoint timestamp (so activity-less lanes sort last
 * among their live/non-live group).
 */
function activityMs(lane: Lane): number {
  const createdAt = lane.latestCheckpoint?.createdAt;
  if (!createdAt) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(createdAt);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * Order lanes for display: **live lanes first, then by most recent activity**.
 * Ties (e.g. two activity-less lanes) fall back to branch name for a stable,
 * deterministic order. Returns a new array; the input is not mutated.
 *
 * #7 only needs to set `Lane.status = "live"`; this ordering already lifts
 * live lanes to the top.
 */
export function sortLanes(lanes: Lane[]): Lane[] {
  return [...lanes].sort((a, b) => {
    const liveA = isLive(a);
    const liveB = isLive(b);
    if (liveA !== liveB) return liveA ? -1 : 1;

    const actA = activityMs(a);
    const actB = activityMs(b);
    if (actA !== actB) return actB - actA; // more recent first

    return a.branch.localeCompare(b.branch);
  });
}
