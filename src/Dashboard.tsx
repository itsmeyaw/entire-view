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
import type {
  DomainSnapshot,
  Lane,
  Session,
  Transcript,
} from "@/shared/snapshot";
import { SessionDetail } from "./SessionDetail";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

export interface DashboardProps {
  /** Snapshot source; defaults to the real `/api/snapshot` client. */
  fetchSnapshot?: () => Promise<DomainSnapshot>;
  /**
   * Transcript source, forwarded to {@link SessionDetail}. Defaults to the real
   * `/api/session/...` client. Injectable so tests avoid network I/O.
   */
  fetchTranscript?: (
    checkpointId: string,
    index: number,
  ) => Promise<Transcript>;
}

/**
 * Local session selection (checkpointId + index) for #5's lane-expand → session
 * flow.
 *
 * NOTE FOR THE COORDINATOR / #4: #4 introduces `src/selection.ts` with a
 * top-level `Selection = {kind:'branch',branch} | {kind:'session',branch,sessionId}`
 * lifted into `Dashboard`, plus a `data-testid="session-detail-slot"`
 * placeholder. This local `SessionSelection` + the `<SessionDetail>` render
 * below are the #5 stand-in for that slot's `session` case: at merge, replace
 * this local state with #4's `Selection` and render `<SessionDetail>` inside
 * `session-detail-slot`. `<SessionDetail>` is already self-contained (fetches
 * its own transcript from the (checkpointId,index) props), so the move is
 * mechanical.
 */
interface SessionSelection {
  checkpointId: string;
  index: number;
  session?: Session;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: DomainSnapshot }
  | { status: "error"; message: string };

export function Dashboard({
  fetchSnapshot = defaultFetchSnapshot,
  fetchTranscript,
}: DashboardProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  // #5: which session (if any) is selected. #4 will replace this with its
  // top-level `Selection` union — see SessionSelection's note above.
  const [selectedSession, setSelectedSession] = useState<
    SessionSelection | undefined
  >(undefined);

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
          <MasterPane state={state} onSelectSession={setSelectedSession} />
        </aside>
        {/*
          Detail pane. #4 owns the master–detail selection framework and will
          render a `data-testid="session-detail-slot"` here that switches on its
          `Selection` union (branch detail vs. session detail). For #5 we render
          the session case directly: a self-contained <SessionDetail>. At merge,
          drop <SessionDetail> into #4's session-detail-slot.
        */}
        <main className="flex min-h-0 flex-1 flex-col">
          {selectedSession ? (
            <SessionDetail
              checkpointId={selectedSession.checkpointId}
              index={selectedSession.index}
              session={selectedSession.session}
              fetchTranscript={fetchTranscript}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <p className="text-sm text-muted-foreground">
                Select a branch or session to see details.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function MasterPane({
  state,
  onSelectSession,
}: {
  state: LoadState;
  onSelectSession: (selection: SessionSelection) => void;
}) {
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
          <LaneCard lane={lane} onSelectSession={onSelectSession} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A single branch lane in the master list.
 *
 * The lane's title is a button whose accessible name includes "branch" (so #4
 * can attach branch selection and tests/screen-readers can find it), with a
 * stable `data-testid` (`lane-<branch>`) + `data-worktree` flag.
 *
 * #5 adds lane EXPANSION: when the lane carries `sessions`, a separate expand
 * toggle (`lane-expand-<branch>`, using the shadcn Collapsible primitive)
 * reveals the sessions as distinct selectable items — concurrent sessions on
 * one branch appear as distinct rows. Selecting a session calls
 * `onSelectSession`. The branch-title button is left as a seam for #4's branch
 * selection.
 */
function LaneCard({
  lane,
  onSelectSession,
}: {
  lane: Lane;
  onSelectSession: (selection: SessionSelection) => void;
}) {
  const inWorktree = lane.worktreePath !== undefined;
  const checkpointLabel =
    lane.latestCheckpoint?.shortId ?? lane.latestCheckpoint?.id;
  const sessions = lane.sessions ?? [];
  const hasSessions = sessions.length > 0;
  const [expanded, setExpanded] = useState(false);

  return (
    <Collapsible
      open={expanded}
      onOpenChange={setExpanded}
      className="border-b border-border"
    >
      <div className="flex w-full items-stretch">
        {hasSessions && (
          <CollapsibleTrigger
            data-testid={`lane-expand-${lane.branch}`}
            aria-label={`toggle sessions for ${lane.branch}`}
            aria-expanded={expanded}
            className="flex w-6 shrink-0 items-center justify-center text-xs text-muted-foreground hover:bg-accent"
          >
            {expanded ? "▾" : "▸"}
          </CollapsibleTrigger>
        )}
        <button
          type="button"
          data-testid={`lane-${lane.branch}`}
          data-worktree={inWorktree ? "true" : "false"}
          data-status={lane.status ?? "committed"}
          aria-label={`branch ${lane.branch}`}
          className="flex flex-1 flex-col items-start gap-1 px-4 py-2 text-left hover:bg-accent"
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
      </div>

      {hasSessions && (
        <CollapsibleContent>
          <ul
            className="flex flex-col border-t border-border bg-muted/20"
            aria-label={`sessions for ${lane.branch}`}
          >
            {sessions.map((session) => (
              <li key={`${session.checkpointId}-${session.index}`}>
                <SessionListItem
                  session={session}
                  onSelect={() =>
                    onSelectSession({
                      checkpointId: session.checkpointId,
                      index: session.index,
                      session,
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

/**
 * A single selectable session under an expanded lane. Concurrent sessions are
 * distinguished by their full session id (or index fallback), never truncated.
 */
function SessionListItem({
  session,
  onSelect,
}: {
  session: Session;
  onSelect: () => void;
}) {
  const label = session.sessionId ?? `session #${session.index}`;
  return (
    <button
      type="button"
      data-testid={`session-${session.checkpointId}-${session.index}`}
      aria-label={`session ${label}`}
      onClick={onSelect}
      className="flex w-full flex-col items-start gap-0.5 py-1.5 pl-8 pr-4 text-left hover:bg-accent"
    >
      <span className="truncate font-mono text-xs">{label}</span>
      {session.agent && (
        <span className="text-[0.625rem] text-muted-foreground">
          {session.agent}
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
