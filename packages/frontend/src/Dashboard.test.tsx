// Register happy-dom globals (document/window) BEFORE importing Testing
// Library. ESM evaluates imports in source order, so this side-effect import
// must stay first. Scoping registration here (rather than a global bunfig
// preload) keeps Bun's native fetch/Response intact for the server tests.
import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Dashboard } from "./Dashboard";
import {
  emptySnapshot,
  type BranchDetail,
  type DomainSnapshot,
  type Lane,
} from "@entire-view/lib";

afterEach(() => {
  cleanup();
});

/** A fetcher that resolves to a fixed snapshot, avoiding real network I/O. */
function fixedSnapshot(snapshot: DomainSnapshot): () => Promise<DomainSnapshot> {
  return () => Promise.resolve(snapshot);
}

/** A fixed BranchDetail for a branch, with sensible defaults. */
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

describe("Dashboard", () => {
  test("renders the entire-view header", async () => {
    const { getByRole } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(emptySnapshot("/repo"))} />,
    );

    await waitFor(() => {
      expect(getByRole("banner").textContent).toContain("entire-view");
    });
  });

  test("renders the empty state when there are no lanes", async () => {
    const { findByText } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(emptySnapshot("/repo"))} />,
    );

    expect(await findByText(/no active branches/i)).toBeDefined();
  });

  test("does not show the empty state while loading", () => {
    // A pending promise keeps the component in its loading state.
    const { queryByText } = render(
      <Dashboard fetchSnapshot={() => new Promise(() => {})} />,
    );

    expect(queryByText(/no active branches/i)).toBeNull();
  });

  function snapshotWithLanes(lanes: Lane[]): DomainSnapshot {
    return { ...emptySnapshot("/repo"), lanes };
  }

  test("renders one lane card per lane, exposing branch name and a selection role", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        commitsAhead: 3,
        base: "main",
        latestCheckpoint: { id: "4c79817c4e8d", shortId: "4c79817c4e8d" },
      },
      { branch: "main", hasEntireData: false, status: "idle" },
    ];

    const { findAllByRole, getByText } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    // #4 attaches click-to-select on these — expose them as buttons.
    const cards = await findAllByRole("button", { name: /branch/i });
    expect(cards.length).toBe(2);
    expect(getByText("feature/x")).toBeDefined();
    expect(getByText("main")).toBeDefined();
  });

  test("shows the latest checkpoint short id and commits-ahead badge", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        commitsAhead: 3,
        base: "main",
        latestCheckpoint: { id: "4c79817c4e8d", shortId: "4c79817c4e8d" },
      },
    ];

    const { findByText } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    expect(await findByText(/4c79817c4e8d/)).toBeDefined();
    expect(await findByText(/\+3/)).toBeDefined();
  });

  test("expanding a lane reveals its sessions as distinct selectable items (#5)", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: "90bb4c56307d", shortId: "90bb4c56307d" },
        sessions: [
          { checkpointId: "90bb4c56307d", index: 0, sessionId: "sess-aaa" },
          { checkpointId: "90bb4c56307d", index: 1, sessionId: "sess-bbb" },
        ],
      },
    ];

    const { findByTestId, queryByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    // Sessions are hidden until the lane is expanded.
    await findByTestId("lane-feature/x");
    expect(queryByTestId("session-90bb4c56307d-0")).toBeNull();

    // Expand the lane via its dedicated expand control.
    const expander = await findByTestId("lane-expand-feature/x");
    fireEvent.click(expander);

    // Two concurrent sessions appear as distinct selectable items.
    const s0 = await findByTestId("session-90bb4c56307d-0");
    const s1 = await findByTestId("session-90bb4c56307d-1");
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
  });

  test("clamps the lane list scroll container so the sidebar scrolls instead of growing the page", async () => {
    // The <ScrollArea> that holds the lanes is a flex child; without min-h-0 it
    // keeps its content height (default min-height:auto) and never scrolls, so a
    // tall lane list pushes the whole document to scroll and the detail pane off
    // screen. The scroll container must be allowed to shrink below its content.
    const lanes: Lane[] = [
      { branch: "feature/x", hasEntireData: false, status: "idle" },
    ];

    const { findByTestId, container } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    await findByTestId("lane-feature/x");
    const scrollArea = container.querySelector('[data-slot="scroll-area"]');
    expect(scrollArea).not.toBeNull();
    expect(scrollArea!.className).toMatch(/\bmin-h-0\b/);
  });

  test("bounds an expanded lane's session roster so it scrolls instead of overflowing", async () => {
    // A lane with many sessions must not push the rest of the sidebar off
    // screen: the roster is wrapped in a fixed-height, internally-scrolling box.
    const sessions = Array.from({ length: 20 }, (_, i) => ({
      checkpointId: "90bb4c56307d",
      index: i,
      sessionId: `sess-${i}`,
    }));
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: "90bb4c56307d", shortId: "90bb4c56307d" },
        sessions,
      },
    ];

    const { findByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    fireEvent.click(await findByTestId("lane-expand-feature/x"));

    const roster = await findByTestId("session-roster-feature/x");
    // Bounded height + internal vertical scroll keep a deep roster contained.
    expect(roster.className).toMatch(/\bmax-h-/);
    expect(roster.className).toMatch(/\boverflow-y-auto\b/);
  });

  test("selecting a session renders the SessionDetail for it (#5)", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: "90bb4c56307d", shortId: "90bb4c56307d" },
        sessions: [
          { checkpointId: "90bb4c56307d", index: 0, sessionId: "sess-aaa" },
        ],
      },
    ];

    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))}
        fetchTranscript={() =>
          Promise.resolve({
            session: { checkpointId: "90bb4c56307d", index: 0 },
            items: [{ kind: "user", text: "hello from the transcript" }],
            warnings: [],
          })
        }
      />,
    );

    fireEvent.click(await findByTestId("lane-expand-feature/x"));
    fireEvent.click(await findByTestId("session-90bb4c56307d-0"));

    // The detail pane now hosts a SessionDetail with the transcript.
    const detail = await findByTestId("session-detail");
    expect(detail).toBeDefined();
    expect(await findByTestId("session-detail")).toBeDefined();
  });

  test("shows a compact attribution indicator on a lane with attribution (#6)", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: "90bb4c56307d", shortId: "90bb4c56307d" },
        attribution: {
          agentPercentage: 73,
          agentLines: 146,
          totalLines: 200,
          humanLines: 54,
        },
      },
    ];

    const { findByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    const indicator = await findByTestId("lane-attribution-feature/x");
    expect(indicator.textContent).toMatch(/73%\s*agent/i);
  });

  test("omits the attribution indicator when the lane has none (#6)", async () => {
    const lanes: Lane[] = [
      { branch: "main", hasEntireData: false, status: "idle" },
    ];

    const { findByTestId, queryByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    await findByTestId("lane-main");
    expect(queryByTestId("lane-attribution-main")).toBeNull();
  });

  test("marks lanes that are checked out in a worktree", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/wt",
        hasEntireData: false,
        status: "idle",
        worktreePath: "/tmp/wt",
      },
    ];

    const { findByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    const card = await findByTestId("lane-feature/wt");
    expect(card.getAttribute("data-worktree")).toBe("true");
  });
});

describe("Dashboard live (#7)", () => {
  function snapshotWithLanes(lanes: Lane[]): DomainSnapshot {
    return { ...emptySnapshot("/repo"), lanes };
  }

  test("shows live progress for a lane with a live session", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/live",
        hasEntireData: true,
        status: "live",
        liveSessions: [
          {
            sessionId: "live-1",
            branch: "feature/live",
            phase: "active",
            turnId: "turn-1",
            lastPrompt: "implement the thing",
            agentType: "Claude Code",
          },
        ],
      },
    ];

    const { findByTestId } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))} />,
    );

    const card = await findByTestId("lane-feature/live");
    expect(card.getAttribute("data-status")).toBe("live");
    // Live progress (last prompt) surfaces on the card.
    expect(card.textContent).toContain("implement the thing");
  });

  test("updates lanes in real time from an SSE snapshot event (no manual refresh)", async () => {
    let pushSnapshot: ((s: DomainSnapshot) => void) | undefined;
    const initial = snapshotWithLanes([
      { branch: "feature/x", hasEntireData: false, status: "idle" },
    ]);

    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(initial)}
        subscribeToSnapshots={({ onSnapshot }) => {
          pushSnapshot = onSnapshot;
          return { close() {} };
        }}
      />,
    );

    const before = await findByTestId("lane-feature/x");
    expect(before.getAttribute("data-status")).toBe("idle");

    // Server pushes a fresh snapshot over SSE promoting the lane to live.
    pushSnapshot!(
      snapshotWithLanes([
        {
          branch: "feature/x",
          hasEntireData: true,
          status: "live",
          liveSessions: [
            { sessionId: "s", branch: "feature/x", phase: "active", turnId: "t" },
          ],
        },
      ]),
    );

    await waitFor(() => {
      const el = document.querySelector('[data-testid="lane-feature/x"]');
      expect(el?.getAttribute("data-status")).toBe("live");
    });
  });

  test("shows a connection status indicator", async () => {
    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(emptySnapshot("/repo"))}
        subscribeToSnapshots={({ onStatus }) => {
          onStatus?.("connected");
          return { close() {} };
        }}
      />,
    );
    const indicator = await findByTestId("connection-status");
    expect(indicator).toBeDefined();
  });
});

describe("Dashboard master–detail selection", () => {
  const lanes: Lane[] = [
    {
      branch: "feature/x",
      hasEntireData: true,
      status: "committed",
      commitsAhead: 2,
      base: "main",
      latestCheckpoint: { id: "4c79817c4e8d", shortId: "4c79817c4e8d" },
    },
    { branch: "main", hasEntireData: false, status: "idle" },
  ];

  function snapshotWithLanes(ls: Lane[]): DomainSnapshot {
    return { ...emptySnapshot("/repo"), lanes: ls };
  }

  test("shows a placeholder in the detail pane before any selection", async () => {
    const { findByText } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))}
        fetchBranchDetail={() => Promise.resolve(makeBranchDetail())}
      />,
    );
    expect(await findByText(/select a branch or session/i)).toBeDefined();
  });

  test("selecting a lane swaps in the branch detail panel while the lane list remains", async () => {
    const detail = makeBranchDetail({
      branch: "feature/x",
      base: "main",
      commitsAhead: [
        {
          sha: "1".repeat(40),
          shortSha: "1111111",
          subject: "add the thing",
          committedAt: "2026-07-09T10:00:00.000Z",
          checkpointId: "4c79817c4e8d",
        },
      ],
      timeline: [
        {
          kind: "commit",
          commit: {
            sha: "1".repeat(40),
            shortSha: "1111111",
            subject: "add the thing",
            committedAt: "2026-07-09T10:00:00.000Z",
          },
        },
      ],
      stats: {
        totalTokens: {
          inputTokens: 1234,
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 56,
          apiCallCount: 3,
        },
        filesTouchedCount: 7,
        sessionCount: 2,
        checkpointCount: 1,
      },
    });

    const { findByTestId, getByTestId, findAllByText, getByLabelText } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))}
        fetchBranchDetail={() => Promise.resolve(detail)}
      />,
    );

    // Click the lane in the master list.
    const laneCard = await findByTestId("lane-feature/x");
    fireEvent.click(laneCard);

    // The detail panel swaps in and shows branch-detail data.
    const panel = await findByTestId("branch-detail");
    expect(panel).toBeDefined();
    // commits-ahead message (appears in commits-ahead + timeline sections)
    expect((await findAllByText(/add the thing/)).length).toBeGreaterThan(0);
    // aggregate stats surfaced (files touched, session count, total tokens)
    expect(getByTestId("branch-detail").textContent).toContain("7");
    expect(getByTestId("branch-detail").textContent).toContain("2");

    // The master lane list is STILL visible alongside the detail.
    expect(getByLabelText("Branch lanes")).toBeDefined();
    expect(getByTestId("lane-main")).toBeDefined();
  });

  test("renders the session-detail slot for a session selection (placeholder for #5)", async () => {
    // Drive selection through the exposed onSelect by clicking a lane first,
    // then assert the branch branch renders; the session slot is exercised via
    // the initialSelection prop so #5 can drop its component into the slot.
    const { findByTestId } = render(
      <Dashboard
        fetchSnapshot={fixedSnapshot(snapshotWithLanes(lanes))}
        fetchBranchDetail={() => Promise.resolve(makeBranchDetail())}
        initialSelection={{
          kind: "session",
          branch: "feature/x",
          sessionId: "s-1",
        }}
      />,
    );

    expect(await findByTestId("session-detail-slot")).toBeDefined();
  });
});
