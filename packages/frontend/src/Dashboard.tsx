/**
 * Dashboard shell — SEAM 3.
 *
 * The master-detail scaffold for the fleet dashboard, built from shadcn UI
 * primitives (Button, Badge, Separator, ScrollArea, Empty, Alert, Spinner,
 * Collapsible). It renders:
 *   - a header ("entire-view"),
 *   - a master pane (the lane list) which shows a clean empty state when there
 *     are no lanes, and whose lanes expand to reveal their sessions (#5),
 *   - a detail pane that switches on the current selection: a branch (#4) shows
 *     `<BranchDetail>`; a session (#5) shows `<SessionDetail>`.
 *
 * It fetches the snapshot via an injectable `fetchSnapshot` prop (defaulting to
 * the real API client) so tests can drive it with a fixed snapshot and no
 * network I/O. Selection is a single `Selection` union (see `./selection`)
 * lifted into `Dashboard` and threaded to the lane list via `onSelect`.
 *
 * #7 LIVE (SSE): after the initial `fetchSnapshot`, the Dashboard subscribes to
 * `/api/events` via an injectable `subscribeToSnapshots` prop (defaulting to
 * the real `lib/events` client). Each pushed snapshot REPLACES the snapshot
 * state, so lanes re-render with live/idle/committed status + live progress
 * WITHOUT a manual refresh, and the open `<SessionDetail>` re-fetches to follow
 * new turns. A small connection indicator (shadcn Badge) reflects the SSE
 * connection state; `EventSource` auto-reconnects on drop. The subscription is
 * guarded/injectable so existing tests (which pass a static `fetchSnapshot` and
 * no SSE) run with a no-op stream. All #7 wiring is kept in clearly-commented,
 * cohesive blocks so #6/#9's small UI additions merge cleanly on top.
 */

import { useEffect, useState } from "react";
import {
  ChevronRightIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  SquareStackIcon,
} from "lucide-react";
import {
  fetchBranchDetail as defaultFetchBranchDetail,
  fetchSnapshot as defaultFetchSnapshot,
} from "@/lib/api";
import {
  subscribeToSnapshots as defaultSubscribeToSnapshots,
  type SnapshotStreamHandle,
  type SnapshotStreamStatus,
  type SubscribeToSnapshotsOptions,
} from "@/lib/events";
import type {
  BranchDetail as BranchDetailData,
  DomainSnapshot,
  Lane,
  LiveSession,
  Session,
  Transcript,
} from "@entire-view/lib";
import { BranchDetail } from "./BranchDetail";
import { SessionDetail } from "./SessionDetail";
import type { Selection } from "./selection";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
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
   * Transcript source, forwarded to {@link SessionDetail}. Defaults to the real
   * `/api/session/...` client. Injectable so tests avoid network I/O.
   */
  fetchTranscript?: (
    checkpointId: string,
    index: number,
  ) => Promise<Transcript>;
  /**
   * Optional initial selection (mainly for tests / deep-linking). Defaults to
   * no selection (the detail pane shows a placeholder).
   */
  initialSelection?: Selection;
  /**
   * #7 live: SSE subscription source. Defaults to the real `/api/events` client
   * (`lib/events`). Injectable so tests drive updates deterministically; when a
   * test passes only a static `fetchSnapshot` (no override), the default client
   * is guarded — it opens a real `EventSource` only when one exists — so DOM
   * tests without an EventSource simply keep the fetched snapshot.
   */
  subscribeToSnapshots?: (
    options: SubscribeToSnapshotsOptions,
  ) => SnapshotStreamHandle;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: DomainSnapshot }
  | { status: "error"; message: string };

export function Dashboard({
  fetchSnapshot = defaultFetchSnapshot,
  fetchBranchDetail = defaultFetchBranchDetail,
  fetchTranscript,
  initialSelection,
  subscribeToSnapshots = defaultSubscribeToSnapshots,
}: DashboardProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  // Master–detail selection lives here. Threaded down to the lane list via
  // `onSelect`; the detail <main> switches on its `kind` (#4 branch, #5 session).
  const [selection, setSelection] = useState<Selection | undefined>(
    initialSelection,
  );
  // #7 live: SSE connection status for the small header indicator.
  const [connection, setConnection] = useState<SnapshotStreamStatus>(
    "connecting",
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

  // #7 live: subscribe to the SSE snapshot stream. Each pushed snapshot REPLACES
  // the ready-state snapshot, so lanes re-render live with no manual refresh.
  // Guarded/injectable: the default client is a no-op when no EventSource is
  // available, so tests with only a static `fetchSnapshot` are unaffected.
  useEffect(() => {
    let cancelled = false;
    const handle = subscribeToSnapshots({
      onSnapshot: (snapshot) => {
        if (!cancelled) setState({ status: "ready", snapshot });
      },
      onStatus: (status) => {
        if (!cancelled) setConnection(status);
      },
    });
    return () => {
      cancelled = true;
      handle.close();
    };
  }, [subscribeToSnapshots]);

  const laneCount =
    state.status === "ready" ? state.snapshot.lanes.length : undefined;
  const liveCount =
    state.status === "ready"
      ? state.snapshot.lanes.filter((l) => l.status === "live").length
      : 0;

  return (
    <div className="flex h-screen flex-col text-foreground">
      <header
        role="banner"
        className="flex items-center gap-3 border-b border-border/60 bg-background/70 px-5 py-3 backdrop-blur-sm"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex size-7 items-center justify-center rounded-md bg-primary/15 text-primary ring-1 ring-inset ring-primary/25">
            <SquareStackIcon className="size-4" />
          </span>
          <div className="flex flex-col leading-none">
            <h1 className="text-sm font-semibold tracking-tight">
              entire-view
            </h1>
            <span className="mt-0.5 text-[0.6875rem] text-muted-foreground">
              local fleet dashboard
            </span>
          </div>
        </div>

        {laneCount !== undefined && (
          <div className="ml-4 hidden items-center gap-3 text-[0.6875rem] text-muted-foreground sm:flex">
            <span className="tabular-nums">
              <span className="font-medium text-foreground">{laneCount}</span>{" "}
              {laneCount === 1 ? "lane" : "lanes"}
            </span>
            {liveCount > 0 && (
              <span className="flex items-center gap-1.5 tabular-nums">
                <span className="live-dot size-1.5 rounded-full bg-live" />
                <span className="font-medium text-foreground">{liveCount}</span>{" "}
                live
              </span>
            )}
          </div>
        )}

        {/* #7 live: SSE connection indicator. */}
        <ConnectionIndicator status={connection} />
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex min-h-0 w-80 shrink-0 flex-col border-r border-border/60 bg-sidebar/40">
          <MasterPane state={state} onSelect={setSelection} selection={selection} />
        </aside>
        <main className="flex min-h-0 flex-1 flex-col">
          <DetailPane
            selection={selection}
            fetchBranchDetail={fetchBranchDetail}
            fetchTranscript={fetchTranscript}
            transcriptFollowKey={transcriptFollowKey(state, selection)}
            branchRefreshKey={branchRefreshKey(state, selection)}
          />
        </main>
      </div>
    </div>
  );
}

/**
 * #7 live: derive a `followKey` for the OPEN session's transcript so it follows
 * new work as fresh snapshots arrive over SSE. Two sources of change:
 *   - LIVE: an in-flight session's `turnId` + last-interaction time — each new
 *     turn changes the key and re-fetches the transcript.
 *   - COMMITTED: the lane's latest checkpoint id. When a new commit/push lands,
 *     the pushed snapshot reports a new checkpoint (or an updated committed
 *     session set); keying on it re-fetches an OPEN committed session so "old"
 *     sessions refresh instead of staying frozen at their first fetch.
 * Returns undefined only when nothing identifies the lane's committed state, so
 * a lane with no matching snapshot data preserves a single fetch.
 */
function transcriptFollowKey(
  state: LoadState,
  selection: Selection | undefined,
): string | undefined {
  if (state.status !== "ready" || selection?.kind !== "session") return undefined;
  const lane = state.snapshot.lanes.find((l) => l.branch === selection.branch);
  if (!lane) return undefined;
  const live = lane.liveSessions?.[0];
  const liveKey = live
    ? `live:${live.turnId ?? ""}:${live.lastInteractionTime ?? ""}`
    : "";
  // Committed side: the latest checkpoint id moves when a new commit lands.
  const committedKey = lane.latestCheckpoint?.id ?? "";
  if (liveKey === "" && committedKey === "") return undefined;
  return `${liveKey}|${committedKey}`;
}

/**
 * #7 live: derive a `refreshKey` for the OPEN branch detail so it re-fetches its
 * commits/timeline/stats when new work lands on the SELECTED branch as fresh
 * snapshots arrive over SSE. Keyed on the branch's live turn (if any) + its
 * latest checkpoint id, both of which move when a commit/push lands — so an open
 * "old" branch refreshes instead of staying frozen at its first fetch. Scoped to
 * the selected branch only, so an unrelated branch changing does not re-fetch.
 * Returns undefined when nothing identifies the branch's state (single fetch).
 */
function branchRefreshKey(
  state: LoadState,
  selection: Selection | undefined,
): string | undefined {
  if (state.status !== "ready" || selection?.kind !== "branch") return undefined;
  const lane = state.snapshot.lanes.find((l) => l.branch === selection.branch);
  if (!lane) return undefined;
  const live = lane.liveSessions?.[0];
  const liveKey = live
    ? `live:${live.turnId ?? ""}:${live.lastInteractionTime ?? ""}`
    : "";
  const committedKey = lane.latestCheckpoint?.id ?? "";
  if (liveKey === "" && committedKey === "") return undefined;
  return `${liveKey}|${committedKey}`;
}

/**
 * #7 live: a small SSE connection indicator (shadcn Badge). "connected" is a
 * subtle secondary badge; "reconnecting"/"connecting" use the destructive/
 * outline variants so a dropped stream is visible. Exposes `data-testid` +
 * `data-state` for assertions.
 */
function ConnectionIndicator({ status }: { status: SnapshotStreamStatus }) {
  const label =
    status === "connected"
      ? "Live"
      : status === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…";
  const dotClass =
    status === "connected"
      ? "bg-live live-dot"
      : status === "reconnecting"
        ? "bg-destructive animate-pulse"
        : "bg-muted-foreground animate-pulse";
  const textClass =
    status === "connected"
      ? "text-live"
      : status === "reconnecting"
        ? "text-destructive"
        : "text-muted-foreground";
  return (
    <div
      data-testid="connection-status"
      data-state={status}
      className="ml-auto flex items-center gap-2 rounded-full border border-border/70 bg-card/60 px-2.5 py-1"
    >
      <span className={`size-1.5 rounded-full ${dotClass}`} />
      <span
        className={`text-[0.6875rem] font-medium tracking-wide ${textClass}`}
      >
        {label}
      </span>
    </div>
  );
}

/**
 * The detail half of the master–detail layout. Switches on `selection.kind`:
 *   - `"branch"` → the #4 `<BranchDetail>` panel,
 *   - `"session"` → the #5 `<SessionDetail>` (when the selection resolved the
 *     `(checkpointId, index)` pair), inside the `session-detail-slot`,
 *   - none → the initial "select something" placeholder.
 */
function DetailPane({
  selection,
  fetchBranchDetail,
  fetchTranscript,
  transcriptFollowKey,
  branchRefreshKey,
}: {
  selection: Selection | undefined;
  fetchBranchDetail: (branch: string) => Promise<BranchDetailData>;
  fetchTranscript?: (
    checkpointId: string,
    index: number,
  ) => Promise<Transcript>;
  /** #7 live: forwarded to <SessionDetail> so an open transcript follows turns. */
  transcriptFollowKey?: string;
  /** #7 live: forwarded to <BranchDetail> so an open branch follows new commits. */
  branchRefreshKey?: string;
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
        refreshKey={branchRefreshKey}
      />
    );
  }

  // selection.kind === "session": render inside the session-detail-slot. When
  // the selection carries the resolved (checkpointId, index) — i.e. it came
  // from a lane's expanded session list — mount the self-contained
  // <SessionDetail>. Otherwise (e.g. a sessionId-only deep link) show a
  // resolving placeholder.
  return (
    <div
      data-testid="session-detail-slot"
      className="flex min-h-0 flex-1 flex-col"
    >
      {selection.checkpointId !== undefined && selection.index !== undefined ? (
        <SessionDetail
          key={`${selection.checkpointId}-${selection.index}`}
          checkpointId={selection.checkpointId}
          index={selection.index}
          session={selection.session}
          fetchTranscript={fetchTranscript}
          followKey={transcriptFollowKey}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">
            Session {selection.sessionId} on {selection.branch}
          </p>
        </div>
      )}
    </div>
  );
}

function MasterPane({
  state,
  onSelect,
  selection,
}: {
  state: LoadState;
  onSelect: (selection: Selection) => void;
  selection: Selection | undefined;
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
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 pt-4 pb-2">
        <h2 className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Branches
        </h2>
      </div>
      <ul className="flex flex-col gap-1.5 px-3 pb-3" aria-label="Branch lanes">
        {state.snapshot.lanes.map((lane) => (
          <li key={lane.branch}>
            <LaneCard lane={lane} onSelect={onSelect} selection={selection} />
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}

/**
 * A single branch lane in the master list.
 *
 * The lane's title is a shadcn ghost Button whose accessible name includes
 * "branch"; clicking it selects the branch (`{ kind: "branch", branch }`),
 * swapping the detail pane to `<BranchDetail>` while the lane list stays
 * visible. Stable `data-testid` (`lane-<branch>`), `data-worktree`, and
 * `data-status` are exposed for selection and assertions.
 *
 * When the lane carries `sessions` (#5), a dedicated expand toggle
 * (`lane-expand-<branch>`, a shadcn Collapsible) reveals the sessions as
 * distinct selectable items — concurrent sessions on one branch appear as
 * distinct rows. Selecting a session calls `onSelect` with the resolved
 * `(checkpointId, index)` so the detail pane can mount `<SessionDetail>`.
 */
/**
 * Per-status visual treatment for a lane, keyed off `Lane.status`. The card's
 * left rail, dot, and accent all read from here so the fleet's state is legible
 * at a glance: lime = live, amber = idle (checked out, no work yet), blue =
 * committed/historical.
 */
const LANE_STATUS = {
  live: {
    label: "Live",
    rail: "bg-live",
    dot: "bg-live live-dot",
    text: "text-live",
    chip: "border-live/30 bg-live/10 text-live",
  },
  idle: {
    label: "Idle",
    rail: "bg-idle/70",
    dot: "bg-idle",
    text: "text-idle",
    chip: "border-idle/30 bg-idle/10 text-idle",
  },
  committed: {
    label: "Committed",
    rail: "bg-committed/60",
    dot: "bg-committed",
    text: "text-committed",
    chip: "border-committed/30 bg-committed/10 text-committed",
  },
} as const;

function laneStatusStyle(status: Lane["status"]) {
  return LANE_STATUS[status ?? "committed"] ?? LANE_STATUS.committed;
}

function LaneCard({
  lane,
  onSelect,
  selection,
}: {
  lane: Lane;
  onSelect: (selection: Selection) => void;
  selection: Selection | undefined;
}) {
  const inWorktree = lane.worktreePath !== undefined;
  const checkpointLabel =
    lane.latestCheckpoint?.shortId ?? lane.latestCheckpoint?.id;
  const sessions = lane.sessions ?? [];
  const hasSessions = sessions.length > 0;
  const [expanded, setExpanded] = useState(false);
  // #7 live: the in-flight session(s) on this lane. The lane is "live" when any
  // is still active; ENDED in-flight sessions are kept visible too (per the
  // fleet's "past & inactive sessions stay observable" goal) — rendered greyed.
  const isLive = lane.status === "live";
  const liveSessions = lane.liveSessions ?? [];
  const style = laneStatusStyle(lane.status);
  const selected =
    selection?.kind === "branch" && selection.branch === lane.branch;

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded}>
      <div
        data-selected={selected ? "true" : undefined}
        className={`group/lane relative overflow-hidden rounded-lg border bg-card/60 transition-colors ${
          selected
            ? "border-primary/40 bg-card ring-1 ring-inset ring-primary/20"
            : "border-border/60 hover:border-border hover:bg-card"
        }`}
      >
        {/* Status rail — a thin coloured spine down the card's left edge. */}
        <span
          aria-hidden
          className={`absolute inset-y-0 left-0 w-1 ${style.rail} ${
            isLive ? "" : "opacity-70"
          }`}
        />

        <Button
          variant="ghost"
          data-testid={`lane-${lane.branch}`}
          data-worktree={inWorktree ? "true" : "false"}
          data-status={lane.status ?? "committed"}
          aria-label={`branch ${lane.branch}`}
          onClick={() => onSelect({ kind: "branch", branch: lane.branch })}
          className="h-auto w-full flex-col items-start gap-2 rounded-none bg-transparent px-3.5 py-3 pl-4 text-left hover:bg-transparent dark:hover:bg-transparent"
        >
          <div className="flex w-full items-center gap-2">
            <span
              aria-label={isLive ? "live" : undefined}
              className={`size-2 shrink-0 rounded-full ${style.dot}`}
            />
            <span className="truncate text-sm font-semibold text-foreground">
              {lane.branch}
            </span>
            {inWorktree && (
              <SquareStackIcon
                aria-label="worktree"
                className="size-3 shrink-0 text-muted-foreground"
              />
            )}
            <span
              className={`ml-auto shrink-0 rounded-full border px-1.5 py-px text-[0.625rem] font-medium tracking-wide ${style.chip}`}
            >
              {style.label}
            </span>
          </div>

          <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
            {checkpointLabel !== undefined && (
              <span className="flex items-center gap-1 font-mono text-[0.6875rem] font-normal text-muted-foreground">
                <GitCommitHorizontalIcon className="size-3" />
                {checkpointLabel}
              </span>
            )}
            {typeof lane.commitsAhead === "number" && lane.commitsAhead > 0 && (
              <Badge
                variant="outline"
                className="border-border/70 font-mono text-committed"
              >
                +{lane.commitsAhead} ahead
              </Badge>
            )}
            {/* #6 attribution indicator: agent vs human share of latest work. */}
            {lane.attribution?.agentPercentage !== undefined && (
              <Badge
                data-testid={`lane-attribution-${lane.branch}`}
                variant="outline"
                className="border-border/70 font-normal text-muted-foreground"
              >
                {`${Math.round(lane.attribution.agentPercentage)}% agent`}
              </Badge>
            )}
          </div>

          {/* #7 live: live-progress line(s). All in-flight sessions render —
              active ones highlighted, ended ones greyed but still visible. */}
          {liveSessions.length > 0 && (
            <span className="flex w-full flex-col gap-1.5">
              {liveSessions.map((s) => (
                <LiveProgress key={s.sessionId} session={s} />
              ))}
            </span>
          )}
        </Button>

        {/* Session roster: past & inactive sessions are surfaced directly here,
            not hidden. The expand toggle collapses the full list, but a compact
            summary always shows so inactive/committed sessions stay visible. */}
        {hasSessions && (
          <div className="border-t border-border/50 px-2 pb-2 pt-1.5">
            <CollapsibleTrigger
              data-testid={`lane-expand-${lane.branch}`}
              aria-label={`toggle sessions for ${lane.branch}`}
              aria-expanded={expanded}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[0.6875rem] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronRightIcon
                className={`size-3 transition-transform ${
                  expanded ? "rotate-90" : ""
                }`}
              />
              <span>
                {sessions.length}{" "}
                {sessions.length === 1 ? "session" : "sessions"}
              </span>
              {!expanded && (
                <span className="ml-auto flex items-center gap-1">
                  {sessions.slice(0, 5).map((s) => (
                    <span
                      key={`${s.checkpointId}-${s.index}`}
                      className="size-1.5 rounded-full bg-ended"
                    />
                  ))}
                </span>
              )}
            </CollapsibleTrigger>

            <CollapsibleContent>
              {/* Bound the roster: a deep session list scrolls WITHIN this box
                  (fixed max-height + native overflow) instead of stretching the
                  lane and pushing the rest of the sidebar past the viewport. */}
              <ul
                data-testid={`session-roster-${lane.branch}`}
                className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto"
                aria-label={`sessions for ${lane.branch}`}
              >
                {sessions.map((session) => (
                  <li key={`${session.checkpointId}-${session.index}`}>
                    <SessionListItem
                      session={session}
                      selected={
                        selection?.kind === "session" &&
                        selection.checkpointId === session.checkpointId &&
                        selection.index === session.index
                      }
                      onSelect={() =>
                        onSelect({
                          kind: "session",
                          branch: lane.branch,
                          sessionId:
                            session.sessionId ??
                            `${session.checkpointId}-${session.index}`,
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
          </div>
        )}
      </div>
    </Collapsible>
  );
}

/**
 * #7 live: the live-progress line shown on a live lane — what the agent is
 * doing right now (phase), the current turn, and its most recent prompt +
 * files touched. Fed from the live-session JSON fields
 * (`phase`/`turn_id`/`last_prompt`/`files_touched`). Kept compact; the full
 * transcript is still reached by selecting a session.
 */
function LiveProgress({ session }: { session: LiveSession }) {
  const filesCount = session.filesTouched?.length ?? 0;
  // An in-flight session whose phase is no longer "active" is a PAST/inactive
  // session: keep it visible, but greyed and without the live glow.
  const active = (session.phase ?? "active") === "active";
  return (
    <span
      className={`flex w-full flex-col gap-1 rounded-md border px-2.5 py-2 ${
        active
          ? "border-live/20 bg-live/5"
          : "border-border/50 bg-muted/20"
      }`}
    >
      <span
        className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.625rem] font-medium ${
          active ? "text-live/90" : "text-muted-foreground"
        }`}
      >
        <span className="flex items-center gap-1">
          <span
            className={`size-1.5 rounded-full ${
              active ? "bg-live live-dot" : "bg-ended"
            }`}
          />
          {session.agentType ?? "session"}
        </span>
        {session.phase && (
          <span className="text-muted-foreground">· {session.phase}</span>
        )}
        {session.turnId && (
          <span className="font-mono text-muted-foreground">
            · turn {session.turnId.slice(0, 8)}
          </span>
        )}
        {filesCount > 0 && (
          <span className="text-muted-foreground">· {filesCount} files</span>
        )}
      </span>
      {session.lastPrompt && (
        <span className="line-clamp-2 text-[0.6875rem] font-normal leading-snug text-foreground/70">
          {session.lastPrompt}
        </span>
      )}
    </span>
  );
}

/**
 * A single selectable session under an expanded lane. Concurrent sessions are
 * distinguished by their full session id (or index fallback), never truncated.
 *
 * Because a lane surfaces sessions from ALL of the branch's checkpoints (not
 * just the latest), each row also shows a compact checkpoint id so sessions from
 * different checkpoints are distinguishable and visually groupable.
 */
function SessionListItem({
  session,
  onSelect,
  selected,
}: {
  session: Session;
  onSelect: () => void;
  selected?: boolean;
}) {
  const label = session.sessionId ?? `session #${session.index}`;
  // Display-only short checkpoint id (leading slice). The full id stays
  // authoritative for selection/lookup; this is purely a grouping hint.
  const checkpointShort = session.checkpointId.slice(0, 12);
  return (
    <button
      type="button"
      data-testid={`session-${session.checkpointId}-${session.index}`}
      aria-label={`session ${label}`}
      onClick={onSelect}
      className={`flex w-full items-center gap-2 rounded-md py-1.5 pl-4 pr-2.5 text-left transition-colors ${
        selected
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
      }`}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-ended" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-[0.6875rem] text-foreground/90">
          {label}
        </span>
        <span className="flex items-center gap-1.5 text-[0.625rem] text-muted-foreground">
          <span className="flex items-center gap-1 font-mono">
            <GitCommitHorizontalIcon className="size-2.5" />
            {checkpointShort}
          </span>
          {session.agent && <span className="truncate">· {session.agent}</span>}
        </span>
      </span>
    </button>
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
