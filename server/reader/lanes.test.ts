import { describe, expect, test } from "bun:test";
import { sortLanes } from "./lanes";
import type { Lane } from "@/shared/snapshot";

/** Minimal lane factory for sort tests. */
function lane(partial: Partial<Lane> & { branch: string }): Lane {
  return { hasEntireData: false, ...partial };
}

describe("sortLanes", () => {
  test("orders live lanes before non-live lanes", () => {
    const committed = lane({
      branch: "old-but-recent",
      status: "committed",
      latestCheckpoint: { id: "aaa", createdAt: "2026-07-09T12:00:00Z" },
    });
    const live = lane({
      branch: "live-quiet",
      status: "live",
      latestCheckpoint: { id: "bbb", createdAt: "2026-01-01T00:00:00Z" },
    });

    const sorted = sortLanes([committed, live]);

    expect(sorted.map((l) => l.branch)).toEqual(["live-quiet", "old-but-recent"]);
  });

  test("orders non-live lanes by most recent activity first", () => {
    const older = lane({
      branch: "older",
      latestCheckpoint: { id: "a", createdAt: "2026-01-01T00:00:00Z" },
    });
    const newer = lane({
      branch: "newer",
      latestCheckpoint: { id: "b", createdAt: "2026-07-09T00:00:00Z" },
    });

    const sorted = sortLanes([older, newer]);

    expect(sorted.map((l) => l.branch)).toEqual(["newer", "older"]);
  });

  test("orders lanes with a checkpoint before lanes without, tie-broken by branch name", () => {
    const noActivityB = lane({ branch: "zeta" });
    const noActivityA = lane({ branch: "alpha" });
    const withActivity = lane({
      branch: "has-checkpoint",
      latestCheckpoint: { id: "c", createdAt: "2026-05-01T00:00:00Z" },
    });

    const sorted = sortLanes([noActivityB, withActivity, noActivityA]);

    expect(sorted.map((l) => l.branch)).toEqual([
      "has-checkpoint",
      "alpha",
      "zeta",
    ]);
  });

  test("does not mutate the input array", () => {
    const input = [
      lane({ branch: "b" }),
      lane({
        branch: "a",
        latestCheckpoint: { id: "x", createdAt: "2026-07-01T00:00:00Z" },
      }),
    ];
    const snapshot = [...input];

    sortLanes(input);

    expect(input).toEqual(snapshot);
  });
});
