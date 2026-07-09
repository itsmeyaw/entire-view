/**
 * Dashboard shell — SEAM 3.
 *
 * The master-detail scaffold for the fleet dashboard, built from shadcn UI
 * primitives (Button, Badge, Card, Separator, ScrollArea, Empty, Alert,
 * Spinner). It renders:
 *   - a header ("entire-view"),
 *   - a master pane (the lane list) which shows a clean empty state when there
 *     are no lanes,
 *   - a detail pane that switches on the current selection (#4/#5).
 *
 * It fetches the snapshot via an injectable `fetchSnapshot` prop (defaulting to
 * the real API client) so tests can drive it with a fixed snapshot and no
 * network I/O. #4 owns the selection framework here; #5 drops its
 * `<SessionDetail>` into the `session-detail-slot`. #7 layers SSE updates.
 */

import { useEffect, useState } from "react";
import { GitBranchIcon, SquareStackIcon } from "lucide-react";
import {
  fetchBranchDetail as defaultFetchBranchDetail,
  fetchSnapshot as defaultFetchSnapshot,
} from "@/lib/api";
import type {
  BranchDetail as BranchDetailData,
  DomainSnapshot,
  Lane,
} from "@/shared/snapshot";
import { BranchDetail } from "./BranchDetail";
import type { Selection } from "./selection";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";

export interface DashboardProps {
  /** Snapshot source; defaults to the real `/api/snapshot` client. */
  fetchSnapshot?: () => Promise<DomainSnapshot>;
  /**
   * Branch-detail source, threaded to `<BranchDetail>`; defaults to the real
   * `/api/branch/:branch` client. Injectable so tests avoid network I/O.
   */
  fetchBranchDetail?: (branch: string) => Promise<BranchDetailData>;
  /**
   * Optional initial selection (mainly for tests / deep-linking). Defaults to
   * no selection (the detail pane shows a placeholder).
   */
  initialSelection?: Selection;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: DomainSnapshot }
  | { status: "error"; message: string };

export function Dashboard({
  fetchSnapshot = defaultFetchSnapshot,
  fetchBranchDetail = defaultFetchBranchDetail,
  initialSelection,
}: DashboardProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  // Master–detail selection lives here (#4 owns this seam). Threaded down to
  // the lane list via `onSelect`; the detail <main> switches on its `kind`.
  const [selection, setSelection] = useState<Selection | undefined>(
    initialSelection,
  );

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
      <header role="banner" className="flex items-center gap-2 px-4 py-3">
        <h1 className="text-sm font-semibold tracking-tight">entire-view</h1>
        <span className="text-xs text-muted-foreground">
          local fleet dashboard
        </span>
      </header>
      <Separator />

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col">
          <MasterPane state={state} onSelect={setSelection} />
        </aside>
        <Separator orientation="vertical" />
        <main className="flex min-h-0 flex-1">
          <DetailPane
            selection={selection}
            fetchBranchDetail={fetchBranchDetail}
          />
        </main>
      </div>
    </div>
  );
}

/**
 * The detail half of the master–detail layout. Switches on `selection.kind`:
 *   - `"branch"` → the #4 `<BranchDetail>` panel,
 *   - `"session"` → a placeholder slot that #5 fills with `<SessionDetail>`,
 *   - none → the initial "select something" placeholder.
 */
function DetailPane({
  selection,
  fetchBranchDetail,
}: {
  selection: Selection | undefined;
  fetchBranchDetail: (branch: string) => Promise<BranchDetailData>;
}) {
  if (selection === undefined) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty className="border-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SquareStackIcon />
            </EmptyMedia>
            <EmptyTitle>Nothing selected</EmptyTitle>
            <EmptyDescription>
              Select a branch or session to see details.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  if (selection.kind === "branch") {
    return (
      <BranchDetail
        key={selection.branch}
        branch={selection.branch}
        fetchBranchDetail={fetchBranchDetail}
      />
    );
  }

  // selection.kind === "session"
  return (
    <div
      data-testid="session-detail-slot"
      className="flex flex-1 items-center justify-center p-6"
    >
      {/* #5 fills session detail here */}
      <p className="text-sm text-muted-foreground">
        Session {selection.sessionId} on {selection.branch}
      </p>
    </div>
  );
}

function MasterPane({
  state,
  onSelect,
}: {
  state: LoadState;
  onSelect: (selection: Selection) => void;
}) {
  if (state.status === "loading") {
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Spinner />
        Loading fleet…
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertTitle>Failed to load snapshot</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (state.snapshot.lanes.length === 0) {
    return <EmptyState />;
  }

  return (
    <ScrollArea className="flex-1">
      <ul className="flex flex-col gap-1 p-2" aria-label="Branch lanes">
        {state.snapshot.lanes.map((lane) => (
          <li key={lane.branch}>
            <LaneCard lane={lane} onSelect={onSelect} />
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}

/**
 * A single branch lane in the master list. Rendered as a shadcn ghost Button
 * that, when clicked, selects this branch (`{ kind: "branch", branch }`) —
 * swapping the detail pane to `<BranchDetail>` while the lane list stays
 * visible. The accessible name includes "branch" so tests/screen-readers can
 * find it. A stable `data-testid` (`lane-<branch>`), `data-worktree`, and
 * `data-status` are exposed for selection and assertions.
 */
function LaneCard({
  lane,
  onSelect,
}: {
  lane: Lane;
  onSelect: (selection: Selection) => void;
}) {
  const inWorktree = lane.worktreePath !== undefined;
  const checkpointLabel =
    lane.latestCheckpoint?.shortId ?? lane.latestCheckpoint?.id;

  return (
    <Button
      variant="ghost"
      data-testid={`lane-${lane.branch}`}
      data-worktree={inWorktree ? "true" : "false"}
      data-status={lane.status ?? "committed"}
      aria-label={`branch ${lane.branch}`}
      onClick={() => onSelect({ kind: "branch", branch: lane.branch })}
      className="h-auto w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left"
    >
      <div className="flex w-full items-center gap-2">
        <span className="truncate text-sm font-medium">{lane.branch}</span>
        {inWorktree && (
          <SquareStackIcon
            aria-label="worktree"
            className="size-3 text-muted-foreground"
          />
        )}
        {typeof lane.commitsAhead === "number" && lane.commitsAhead > 0 && (
          <Badge variant="secondary" className="ml-auto">
            +{lane.commitsAhead}
          </Badge>
        )}
      </div>
      {checkpointLabel !== undefined && (
        <span className="font-mono text-xs font-normal text-muted-foreground">
          {checkpointLabel}
        </span>
      )}
    </Button>
  );
}

function EmptyState() {
  return (
    <Empty className="flex-1 border-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <GitBranchIcon />
        </EmptyMedia>
        <EmptyTitle>No active branches</EmptyTitle>
        <EmptyDescription>
          Run an agent in this repo and its work will show up here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
