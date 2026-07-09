/**
 * Dashboard shell — SEAM 3.
 *
 * The master-detail scaffold for the fleet dashboard. This slice renders:
 *   - a header ("entire-view"),
 *   - a master pane (the lane list) which shows a clean empty state when there
 *     are no lanes,
 *   - a detail pane placeholder.
 *
 * It fetches the snapshot via an injectable `fetchSnapshot` prop (defaulting to
 * the real API client) so tests can drive it with a fixed snapshot and no
 * network I/O. Later slices fill the master pane with live lanes (#3), wire the
 * detail pane to branch/session selection (#4/#5), and layer SSE updates (#7).
 */

import { useEffect, useState } from "react";
import { fetchSnapshot as defaultFetchSnapshot } from "@/lib/api";
import type { DomainSnapshot, Lane } from "@/shared/snapshot";

export interface DashboardProps {
  /** Snapshot source; defaults to the real `/api/snapshot` client. */
  fetchSnapshot?: () => Promise<DomainSnapshot>;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: DomainSnapshot }
  | { status: "error"; message: string };

export function Dashboard({
  fetchSnapshot = defaultFetchSnapshot,
}: DashboardProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    fetchSnapshot()
      .then((snapshot) => {
        if (!cancelled) setState({ status: "ready", snapshot });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSnapshot]);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header
        role="banner"
        className="flex items-center gap-2 border-b border-border px-4 py-3"
      >
        <h1 className="text-sm font-semibold tracking-tight">entire-view</h1>
        <span className="text-xs text-muted-foreground">
          local fleet dashboard
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col border-r border-border">
          <MasterPane state={state} />
        </aside>
        <main className="flex min-h-0 flex-1 items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">
            Select a branch or session to see details.
          </p>
        </main>
      </div>
    </div>
  );
}

function MasterPane({ state }: { state: LoadState }) {
  if (state.status === "loading") {
    return (
      <div className="p-4 text-sm text-muted-foreground">Loading fleet…</div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="p-4 text-sm text-destructive">
        Failed to load snapshot: {state.message}
      </div>
    );
  }

  if (state.snapshot.lanes.length === 0) {
    return <EmptyState />;
  }

  return (
    <ul className="flex flex-col" aria-label="Branch lanes">
      {state.snapshot.lanes.map((lane) => (
        <li key={lane.branch}>
          <LaneCard lane={lane} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A single branch lane in the master list. Rendered as a button so #4 can
 * attach click-to-select without restructuring (the accessible name includes
 * "branch" so tests/screen-readers can find it). A stable `data-testid`
 * (`lane-<branch>`) and `data-worktree` flag are exposed for selection and
 * assertions.
 */
function LaneCard({ lane }: { lane: Lane }) {
  const inWorktree = lane.worktreePath !== undefined;
  const checkpointLabel = lane.latestCheckpoint?.shortId ?? lane.latestCheckpoint?.id;

  return (
    <button
      type="button"
      data-testid={`lane-${lane.branch}`}
      data-worktree={inWorktree ? "true" : "false"}
      data-status={lane.status ?? "committed"}
      aria-label={`branch ${lane.branch}`}
      className="flex w-full flex-col items-start gap-1 border-b border-border px-4 py-2 text-left hover:bg-accent"
    >
      <div className="flex w-full items-center gap-2">
        <span className="truncate text-sm font-medium">{lane.branch}</span>
        {inWorktree && (
          <span
            title="Checked out in a worktree"
            aria-label="worktree"
            className="text-xs text-muted-foreground"
          >
            ⧉
          </span>
        )}
        {typeof lane.commitsAhead === "number" && lane.commitsAhead > 0 && (
          <span className="ml-auto rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            +{lane.commitsAhead}
          </span>
        )}
      </div>
      {checkpointLabel !== undefined && (
        <span className="font-mono text-xs text-muted-foreground">
          {checkpointLabel}
        </span>
      )}
    </button>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
      <p className="text-sm font-medium">No active branches</p>
      <p className="text-xs text-muted-foreground">
        Run an agent in this repo and its work will show up here.
      </p>
    </div>
  );
}
