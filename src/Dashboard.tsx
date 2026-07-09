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
import { GitBranchIcon, SquareStackIcon } from "lucide-react";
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
} from "@/shared/snapshot";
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

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header role="banner" className="flex items-center gap-2 px-4 py-3">
        <h1 className="text-sm font-semibold tracking-tight">entire-view</h1>
        <span className="text-xs text-muted-foreground">
          local fleet dashboard
        </span>
        {/* #7 live: SSE connection indicator. */}
        <ConnectionIndicator status={connection} />
      </header>
      <Separator />

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col">
          <MasterPane state={state} onSelect={setSelection} />
        </aside>
        <Separator orientation="vertical" />
        <main className="flex min-h-0 flex-1 flex-col">
          <DetailPane
            selection={selection}
            fetchBranchDetail={fetchBranchDetail}
            fetchTranscript={fetchTranscript}
            transcriptFollowKey={transcriptFollowKey(state, selection)}
          />
        </main>
      </div>
    </div>
  );
}

/**
 * #7 live: derive a `followKey` for the OPEN session's transcript so it follows
 * new turns. When the selected session's branch has a live session, key on that
 * live session's `turnId` + last-interaction time; each new turn changes the
 * key and re-fetches the transcript. Returns undefined for committed sessions
 * (nothing to follow), preserving their single fetch.
 */
function transcriptFollowKey(
  state: LoadState,
  selection: Selection | undefined,
): string | undefined {
  if (state.status !== "ready" || selection?.kind !== "session") return undefined;
  const lane = state.snapshot.lanes.find((l) => l.branch === selection.branch);
  const live = lane?.liveSessions?.[0];
  if (!live) return undefined;
  return `${live.turnId ?? ""}:${live.lastInteractionTime ?? ""}`;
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
  const variant =
    status === "connected"
      ? "secondary"
      : status === "reconnecting"
        ? "destructive"
        : "outline";
  return (
    <Badge
      data-testid="connection-status"
      data-state={status}
      variant={variant}
      className="ml-auto"
    >
      {label}
    </Badge>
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
}: {
  selection: Selection | undefined;
  fetchBranchDetail: (branch: string) => Promise<BranchDetailData>;
  fetchTranscript?: (
    checkpointId: string,
    index: number,
  ) => Promise<Transcript>;
  /** #7 live: forwarded to <SessionDetail> so an open transcript follows turns. */
  transcriptFollowKey?: string;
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
          branch={selection.branch}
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
  const sessions = lane.sessions ?? [];
  const hasSessions = sessions.length > 0;
  const [expanded, setExpanded] = useState(false);
  // #7 live: the primary in-flight session on this lane (if any) drives the
  // live badge + progress line.
  const isLive = lane.status === "live";
  const liveSession = (lane.liveSessions ?? [])[0];

  return (
    <Collapsible open={expanded} onOpenChange={setExpanded}>
      <div className="flex w-full items-stretch gap-1">
        {hasSessions && (
          <CollapsibleTrigger
            data-testid={`lane-expand-${lane.branch}`}
            aria-label={`toggle sessions for ${lane.branch}`}
            aria-expanded={expanded}
            className="flex w-5 shrink-0 items-center justify-center rounded-md text-xs text-muted-foreground hover:bg-accent"
          >
            {expanded ? "▾" : "▸"}
          </CollapsibleTrigger>
        )}
        <Button
          variant="ghost"
          data-testid={`lane-${lane.branch}`}
          data-worktree={inWorktree ? "true" : "false"}
          data-status={lane.status ?? "committed"}
          aria-label={`branch ${lane.branch}`}
          onClick={() => onSelect({ kind: "branch", branch: lane.branch })}
          className="h-auto flex-1 flex-col items-start gap-1 rounded-md px-3 py-2 text-left"
        >
          <div className="flex w-full items-center gap-2">
            {/* #7 live: a pulsing dot marks a lane with an in-flight session. */}
            {isLive && (
              <span
                aria-label="live"
                className="size-2 shrink-0 animate-pulse rounded-full bg-green-500"
              />
            )}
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
          {/* #7 live: live-progress line (phase + current prompt/turn). */}
          {isLive && liveSession && <LiveProgress session={liveSession} />}
          {/* #6 attribution indicator: agent vs human share of latest work. */}
          {lane.attribution?.agentPercentage !== undefined && (
            <Badge
              data-testid={`lane-attribution-${lane.branch}`}
              variant="outline"
              className="font-normal"
            >
              {`${Math.round(lane.attribution.agentPercentage)}% agent`}
            </Badge>
          )}
        </Button>
      </div>

      {hasSessions && (
        <CollapsibleContent>
          <ul
            className="mt-1 flex flex-col gap-0.5"
            aria-label={`sessions for ${lane.branch}`}
          >
            {sessions.map((session) => (
              <li key={`${session.checkpointId}-${session.index}`}>
                <SessionListItem
                  session={session}
                  onSelect={() =>
                    onSelect({
                      kind: "session",
                      branch: lane.branch,
                      sessionId:
                        session.sessionId ?? `${session.checkpointId}-${session.index}`,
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
 * #7 live: the live-progress line shown on a live lane — what the agent is
 * doing right now (phase), the current turn, and its most recent prompt +
 * files touched. Fed from the live-session JSON fields
 * (`phase`/`turn_id`/`last_prompt`/`files_touched`). Kept compact; the full
 * transcript is still reached by selecting a session.
 */
function LiveProgress({ session }: { session: LiveSession }) {
  const filesCount = session.filesTouched?.length ?? 0;
  return (
    <span className="flex w-full flex-col gap-0.5">
      <span className="flex items-center gap-1 text-[0.625rem] text-muted-foreground">
        {session.agentType && <span>{session.agentType}</span>}
        {session.phase && <span>· {session.phase}</span>}
        {session.turnId && (
          <span className="font-mono">· turn {session.turnId.slice(0, 8)}</span>
        )}
        {filesCount > 0 && <span>· {filesCount} files</span>}
      </span>
      {session.lastPrompt && (
        <span className="line-clamp-2 text-[0.625rem] font-normal text-muted-foreground/80">
          {session.lastPrompt}
        </span>
      )}
    </span>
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
      className="flex w-full flex-col items-start gap-0.5 rounded-md py-1.5 pl-8 pr-3 text-left hover:bg-accent"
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
