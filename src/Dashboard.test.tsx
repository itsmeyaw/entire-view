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
  type DomainSnapshot,
  type Lane,
} from "@/shared/snapshot";

afterEach(() => {
  cleanup();
});

/** A fetcher that resolves to a fixed snapshot, avoiding real network I/O. */
function fixedSnapshot(snapshot: DomainSnapshot): () => Promise<DomainSnapshot> {
  return () => Promise.resolve(snapshot);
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
