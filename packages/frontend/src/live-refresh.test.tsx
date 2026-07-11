/**
 * Regression: "live status updates, but OLD (committed) sessions/branches do not
 * refresh when a new commit / push lands."
 *
 * The master list already re-renders from each SSE snapshot (covered by the
 * Dashboard live tests). These pin the DETAIL panes, which fetch their own data:
 * an open committed <SessionDetail> and <BranchDetail> must re-fetch when a fresh
 * snapshot reports new committed work on the selected branch (a new checkpoint /
 * commits-ahead), not only when a live session takes a turn.
 */
import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Dashboard } from "./Dashboard";
import {
  emptySnapshot,
  type BranchDetail,
  type DomainSnapshot,
  type Lane,
  type Transcript,
} from "@entire-view/lib";

afterEach(() => {
  cleanup();
});

function snap(lanes: Lane[]): DomainSnapshot {
  return { ...emptySnapshot("/repo"), lanes };
}

function makeBranchDetail(overrides: Partial<BranchDetail> = {}): BranchDetail {
  return {
    branch: "feature/x",
    base: "main",
    commitsAhead: [],
    timeline: [],
    stats: {
      totalTokens: {
        inputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        apiCallCount: 0,
      },
      filesTouchedCount: 0,
      sessionCount: 0,
      checkpointCount: 0,
    },
    ...overrides,
  };
}

describe("live refresh of committed detail on new commit/push", () => {
  test("open committed session re-fetches its transcript when a new checkpoint lands", async () => {
    let push: ((s: DomainSnapshot) => void) | undefined;
    let transcriptFetches = 0;

    const laneV1: Lane = {
      branch: "feature/x",
      hasEntireData: true,
      status: "committed",
      latestCheckpoint: { id: "ckpt-1", shortId: "ckpt-1" },
      sessions: [{ checkpointId: "ckpt-1", index: 0, sessionId: "sess-aaa" }],
    };

    const fetchTranscript = (): Promise<Transcript> => {
      transcriptFetches += 1;
      const n = transcriptFetches;
      return Promise.resolve({
        session: { checkpointId: "ckpt-1", index: 0 },
        items: [{ kind: "user", text: `transcript revision ${n}` }],
        warnings: [],
      });
    };

    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={() => Promise.resolve(snap([laneV1]))}
        fetchTranscript={fetchTranscript}
        subscribeToSnapshots={({ onSnapshot }) => {
          push = onSnapshot;
          return { close() {} };
        }}
      />,
    );

    fireEvent.click(await findByTestId("lane-expand-feature/x"));
    fireEvent.click(await findByTestId("session-ckpt-1-0"));
    await findByTestId("session-detail");
    await waitFor(() => expect(transcriptFetches).toBe(1));

    // A new commit lands on this branch → a new checkpoint appears in the
    // pushed snapshot. The open committed transcript should follow it.
    push!(
      snap([
        {
          ...laneV1,
          latestCheckpoint: { id: "ckpt-2", shortId: "ckpt-2" },
        },
      ]),
    );

    await waitFor(
      () => expect(transcriptFetches).toBeGreaterThan(1),
      { timeout: 1000 },
    );
  });

  test("open branch detail re-fetches when new commits land on the selected branch", async () => {
    let push: ((s: DomainSnapshot) => void) | undefined;
    let branchFetches = 0;

    const lane: Lane = {
      branch: "feature/x",
      hasEntireData: true,
      status: "committed",
      commitsAhead: 1,
      base: "main",
      latestCheckpoint: { id: "ckpt-1", shortId: "ckpt-1" },
    };

    const fetchBranchDetail = (): Promise<BranchDetail> => {
      branchFetches += 1;
      return Promise.resolve(makeBranchDetail());
    };

    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={() => Promise.resolve(snap([lane]))}
        fetchBranchDetail={fetchBranchDetail}
        subscribeToSnapshots={({ onSnapshot }) => {
          push = onSnapshot;
          return { close() {} };
        }}
      />,
    );

    fireEvent.click(await findByTestId("lane-feature/x"));
    await findByTestId("branch-detail");
    await waitFor(() => expect(branchFetches).toBe(1));

    // New commit lands on feature/x → fresh snapshot (new checkpoint id).
    push!(
      snap([
        { ...lane, commitsAhead: 2, latestCheckpoint: { id: "ckpt-2", shortId: "ckpt-2" } },
      ]),
    );

    await waitFor(
      () => expect(branchFetches).toBeGreaterThan(1),
      { timeout: 1000 },
    );
  });

  test("open branch detail does NOT re-fetch when an unrelated branch changes", async () => {
    let push: ((s: DomainSnapshot) => void) | undefined;
    let branchFetches = 0;

    const selected: Lane = {
      branch: "feature/x",
      hasEntireData: true,
      status: "committed",
      base: "main",
      latestCheckpoint: { id: "ckpt-1", shortId: "ckpt-1" },
    };
    const other: Lane = {
      branch: "feature/y",
      hasEntireData: true,
      status: "committed",
      base: "main",
      latestCheckpoint: { id: "other-1", shortId: "other-1" },
    };

    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={() => Promise.resolve(snap([selected, other]))}
        fetchBranchDetail={() => {
          branchFetches += 1;
          return Promise.resolve(makeBranchDetail());
        }}
        subscribeToSnapshots={({ onSnapshot }) => {
          push = onSnapshot;
          return { close() {} };
        }}
      />,
    );

    fireEvent.click(await findByTestId("lane-feature/x"));
    await findByTestId("branch-detail");
    await waitFor(() => expect(branchFetches).toBe(1));

    // A commit lands on the OTHER branch; feature/x is unchanged.
    push!(
      snap([
        selected,
        { ...other, latestCheckpoint: { id: "other-2", shortId: "other-2" } },
      ]),
    );

    // Give any errant re-fetch a chance to fire, then assert it did not.
    await new Promise((r) => setTimeout(r, 200));
    expect(branchFetches).toBe(1);
  });

  test("session list shows the checkpoint each session belongs to (sessions span multiple checkpoints)", async () => {
    const lane: Lane = {
      branch: "main",
      hasEntireData: true,
      status: "committed",
      latestCheckpoint: { id: "ckpt-newer", shortId: "ckpt-newer" },
      sessions: [
        { checkpointId: "ckpt-newer", index: 0, sessionId: "sess-a" },
        { checkpointId: "ckpt-older", index: 0, sessionId: "sess-b" },
      ],
    };

    const { findByTestId } = render(
      <Dashboard fetchSnapshot={() => Promise.resolve(snap([lane]))} />,
    );

    fireEvent.click(await findByTestId("lane-expand-main"));

    const a = await findByTestId("session-ckpt-newer-0");
    const b = await findByTestId("session-ckpt-older-0");
    // Each row surfaces its checkpoint so sessions from different checkpoints
    // are distinguishable at a glance.
    expect(a.textContent).toContain("ckpt-newer");
    expect(b.textContent).toContain("ckpt-older");
  });
});
