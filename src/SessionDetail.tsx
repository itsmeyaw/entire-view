/**
 * SessionDetail — SEAM 3 (#5).
 *
 * A SELF-CONTAINED session detail pane: given a session's identity
 * (checkpointId + index), it fetches its own {@link Transcript} and renders it
 * chat-style — ordered user / assistant blocks, with tool calls as compact
 * collapsible rows (name + short summary) that expand to full args + result —
 * plus the session's metadata (full token breakdown, files touched,
 * attribution, full ids, timestamps, agent/strategy).
 *
 * INTEGRATION WITH #4's SELECTION FRAMEWORK:
 * #4 lifts top-level selection into `Dashboard` and renders a
 * `data-testid="session-detail-slot"` placeholder for the `session` case. This
 * component is designed to be DROPPED INTO that slot: pass the selected
 * session's `checkpointId` and `index` (from #4's
 * `Selection = {kind:'session',branch,sessionId}` — resolve `sessionId` to the
 * (checkpointId,index) pair via the lane's `sessions`), plus optionally the
 * `Session` summary already on the lane so metadata paints before the
 * transcript finishes loading. It owns NO global selection state.
 *
 * Long transcripts stay smooth: items render inside a scroll container and the
 * list is capped with an explicit "show more" control (see MAX_VISIBLE_ITEMS)
 * so we never mount 100k rows at once.
 */

import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, TerminalIcon } from "lucide-react";
import {
  fetchLandingCommit as defaultFetchLandingCommit,
  fetchSessionTranscript as defaultFetchSessionTranscript,
  openFileInEditor as defaultOpenFileInEditor,
} from "@/lib/api";
import { copyText as defaultCopyText } from "@/lib/clipboard";
import { buildResumeCommand } from "@/lib/resume-command";
import type {
  LandingCommit,
  Session,
  ToolCallTranscriptItem,
  TranscriptItem,
  Transcript,
  TokenUsage,
} from "@/shared/snapshot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
// #6 git-as-context: landing-commit diff view.
import { DiffView } from "./DiffView";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/** How many transcript items to render before requiring an explicit expand. */
const MAX_VISIBLE_ITEMS = 200;

export interface SessionDetailProps {
  /** Full checkpoint id the session lives under (ULID or 12-hex). */
  checkpointId: string;
  /** Zero-based session index (numbered shard). */
  index: number;
  /**
   * Optional session summary already known from the lane, so metadata can paint
   * immediately. When omitted, metadata is filled from the fetched transcript.
   */
  session?: Session;
  /** Transcript source; defaults to the real `/api/session/...` client. */
  fetchTranscript?: (
    checkpointId: string,
    index: number,
  ) => Promise<Transcript>;
  /**
   * #7 live: an opaque key that, when it changes, forces a transcript re-fetch
   * so an OPEN session follows new turns as they arrive over SSE. The Dashboard
   * derives it from the matching live session's `turnId`/last-interaction time,
   * so a new turn re-fetches without remounting. Unset for committed sessions
   * (they never change), preserving their single fetch.
   */
  followKey?: string;
  /**
   * #6 — landing-commit source; defaults to the real `/api/commit/...` client.
   * Resolves to `undefined` when the checkpoint has no landing commit (the
   * git-as-context section is then gracefully omitted). Injectable for tests.
   */
  fetchLandingCommit?: (
    checkpointId: string,
  ) => Promise<LandingCommit | undefined>;
  /**
   * #9 — branch this session lives on, used to build the copy-able `entire
   * session resume <branch>` command. `entire`'s resume is branch-scoped (see
   * lib/resume-command.ts). When omitted, the resume action is hidden.
   */
  branch?: string;
  /**
   * #9 — clipboard writer, injected for testability. Defaults to the real
   * `navigator.clipboard` helper. Used by the copy-resume / copy-id actions.
   */
  copyText?: (text: string) => Promise<void>;
  /**
   * #9 — open-file-in-editor client, injected for testability. Defaults to the
   * real `POST /api/open-file` client. Used by the touched-file open buttons.
   */
  openFile?: (path: string) => Promise<void>;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; transcript: Transcript }
  | { status: "error"; message: string };

export function SessionDetail({
  checkpointId,
  index,
  session,
  fetchTranscript = defaultFetchSessionTranscript,
  followKey,
  fetchLandingCommit = defaultFetchLandingCommit,
  branch,
  copyText = defaultCopyText,
  openFile = defaultOpenFileInEditor,
}: SessionDetailProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [showAll, setShowAll] = useState(false);
  // #6 git-as-context: the checkpoint's landing commit (trailers + diffs).
  const [landing, setLanding] = useState<LandingCommit | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetchTranscript(checkpointId, index)
      .then((transcript) => {
        if (!cancelled) setState({ status: "ready", transcript });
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
    // #7 live: `followKey` in the deps re-runs the fetch when a new turn lands.
  }, [checkpointId, index, fetchTranscript, followKey]);

  // #6: fetch the landing commit in parallel; fail-soft — any error/absence
  // simply leaves the git-context section out (never blocks the transcript).
  useEffect(() => {
    let cancelled = false;
    setLanding(undefined);
    fetchLandingCommit(checkpointId)
      .then((lc) => {
        if (!cancelled) setLanding(lc);
      })
      .catch(() => {
        if (!cancelled) setLanding(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [checkpointId, fetchLandingCommit]);

  // Prefer the freshly-fetched session metadata; fall back to the prop.
  const meta =
    state.status === "ready" ? state.transcript.session : session;

  return (
    <section
      data-testid="session-detail"
      className="flex h-full min-h-0 flex-col"
    >
      {/*
       * A SINGLE scroll region for the entire pane: metadata, landing-commit
       * diff, and transcript all scroll together within `h-full`, so the page
       * body never scrolls and the master lane list stays put. (Nested
       * independent scroll areas previously let the uncapped metadata + diff
       * overflow the viewport — see #BUG1.)
       */}
      <ScrollArea className="min-h-0 flex-1">
        <SessionMetadata
          checkpointId={checkpointId}
          index={index}
          session={meta}
          branch={branch}
          copyText={copyText}
          openFile={openFile}
        />
        {/* #6 landing-commit context: trailers, base→HEAD relation, diffs. */}
        {landing && <LandingCommitSection landing={landing} />}
        <Separator />
        {state.status === "loading" && (
          <p className="p-4 text-sm text-muted-foreground">
            Loading transcript…
          </p>
        )}
        {state.status === "error" && (
          <p className="p-4 text-sm text-destructive">
            Failed to load transcript: {state.message}
          </p>
        )}
        {state.status === "ready" && (
          <TranscriptView
            transcript={state.transcript}
            showAll={showAll}
            onShowAll={() => setShowAll(true)}
          />
        )}
      </ScrollArea>
    </section>
  );
}

/** Format a token count with thousands separators. */
function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function TokenRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-xs tabular-nums">{fmt(value)}</span>
    </div>
  );
}

function TokenBreakdown({ usage }: { usage: TokenUsage }) {
  return (
    <div className="flex flex-col gap-0.5">
      <TokenRow label="Input" value={usage.inputTokens} />
      <TokenRow label="Cache creation" value={usage.cacheCreationTokens} />
      <TokenRow label="Cache read" value={usage.cacheReadTokens} />
      <TokenRow label="Output" value={usage.outputTokens} />
      <TokenRow label="API calls" value={usage.apiCallCount} />
      {usage.subagentTokens && (
        <div className="mt-1 border-t border-border pt-1">
          <p className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
            Subagent tokens
          </p>
          <TokenRow label="Input" value={usage.subagentTokens.inputTokens} />
          <TokenRow
            label="Output"
            value={usage.subagentTokens.outputTokens}
          />
          <TokenRow
            label="API calls"
            value={usage.subagentTokens.apiCallCount}
          />
        </div>
      )}
    </div>
  );
}

function SessionMetadata({
  checkpointId,
  index,
  session,
  branch,
  copyText,
  openFile,
}: {
  checkpointId: string;
  index: number;
  session?: Session;
  branch?: string;
  copyText: (text: string) => Promise<void>;
  openFile: (path: string) => Promise<void>;
}) {
  const sessionId = session?.sessionId;
  return (
    <header className="flex flex-col gap-3 p-5">
      <div className="flex items-center gap-2">
        <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Session
        </span>
        <span className="h-px flex-1 bg-border/60" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {session?.agent && (
          <Badge
            variant="outline"
            className="border-primary/30 bg-primary/10 text-primary"
          >
            {session.agent}
          </Badge>
        )}
        {session?.strategy && <Badge variant="outline">{session.strategy}</Badge>}
        {session?.model && (
          <Badge variant="outline" className="font-mono">
            {session.model}
          </Badge>
        )}
      </div>

      {/* #9 — safe convenience actions toolbar. Non-mutating: copy-to-clipboard
          + open-in-editor only. Coordinate: keep this cohesive `#9` block so it
          merges beside #6's diff/trailer additions. */}
      <SessionActions
        branch={branch}
        sessionId={sessionId}
        checkpointId={checkpointId}
        copyText={copyText}
      />

      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Checkpoint</dt>
        <dd className="font-mono break-all">{checkpointId}</dd>
        <dt className="text-muted-foreground">Session</dt>
        <dd className="font-mono break-all">
          {session?.sessionId ?? `#${index}`}
        </dd>
        {session?.createdAt && (
          <>
            <dt className="text-muted-foreground">Created</dt>
            <dd className="font-mono">{session.createdAt}</dd>
          </>
        )}
      </dl>

      {session?.tokenUsage && (
        <div className="rounded-md border border-border p-2">
          <TokenBreakdown usage={session.tokenUsage} />
        </div>
      )}

      {session?.attribution && (
        <div className="text-xs text-muted-foreground">
          Attribution:{" "}
          {session.attribution.agentPercentage !== undefined ? (
            <span className="font-medium text-foreground">
              {session.attribution.agentPercentage.toFixed(1)}% agent
            </span>
          ) : (
            <span>agent {session.attribution.agentLines ?? 0} lines</span>
          )}
          {session.attribution.totalLines !== undefined && (
            <span> of {session.attribution.totalLines} lines</span>
          )}
        </div>
      )}

      {session?.filesTouched && session.filesTouched.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {session.filesTouched.length} files touched
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-2 font-mono">
            {session.filesTouched.map((file) => (
              <li
                key={file}
                className="flex items-center gap-1 break-all"
              >
                {/* #9 — open a touched file in the user's editor (server
                    action; non-mutating — only launches $EDITOR). */}
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          data-testid={`open-file-${file}`}
                          aria-label={`open ${file} in editor`}
                          className="size-5 shrink-0"
                          onClick={() => {
                            void openFile(file);
                          }}
                        >
                          <ExternalLinkIcon className="size-3" />
                        </Button>
                      }
                    />
                    <TooltipContent>Open in editor</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <span>{file}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </header>
  );
}

/**
 * #6 — Landing-commit context: the git side of the entire story. Shows the
 * landing commit's subject/sha, its `Entire-*` trailers, the base→HEAD relation
 * (commits ahead), the parsed attribution, and the touched-file diffs (via
 * {@link DiffView}). Scoped to the landing commit — NOT a general diff browser.
 */
function LandingCommitSection({ landing }: { landing: LandingCommit }) {
  const { trailers } = landing;
  return (
    <section
      data-testid="landing-commit"
      className="flex flex-col gap-2 border-t border-border p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
          Landing commit
        </span>
        <Badge variant="outline" className="font-mono">
          {landing.shortSha}
        </Badge>
        {typeof landing.commitsAhead === "number" && landing.base && (
          <Badge variant="secondary">
            {`${landing.commitsAhead} ahead of ${landing.base}`}
          </Badge>
        )}
      </div>

      <p className="text-sm font-medium">{landing.subject}</p>

      <div className="flex flex-wrap gap-1.5">
        {trailers.checkpoint && (
          <TrailerBadge label="Checkpoint" value={trailers.checkpoint} />
        )}
        {trailers.session && (
          <TrailerBadge label="Session" value={trailers.session} />
        )}
        {trailers.strategy && (
          <TrailerBadge label="Strategy" value={trailers.strategy} />
        )}
        {trailers.agent && (
          <TrailerBadge label="Agent" value={trailers.agent} />
        )}
      </div>

      {landing.attribution && (
        <div className="text-xs text-muted-foreground">
          Attribution:{" "}
          {landing.attribution.agentPercentage !== undefined && (
            <span className="font-medium text-foreground">
              {landing.attribution.agentPercentage}% agent
            </span>
          )}
          {landing.attribution.agentLines !== undefined &&
            landing.attribution.totalLines !== undefined && (
              <span>
                {" "}
                ({landing.attribution.agentLines}/
                {landing.attribution.totalLines} lines)
              </span>
            )}
        </div>
      )}

      <DiffView files={landing.files} />
    </section>
  );
}

/** A compact `label: value` trailer chip. */
function TrailerBadge({ label, value }: { label: string; value: string }) {
  return (
    <Badge variant="outline" className="max-w-full gap-1 font-mono">
      <span className="text-muted-foreground">{label}:</span>
      <span className="truncate">{value}</span>
    </Badge>
  );
}

/**
 * #9 — the row of safe convenience actions for a session: copy the resume
 * command, copy the full session id, copy the full checkpoint id. All actions
 * are non-mutating (clipboard only) and copy IDs VERBATIM (never truncated).
 */
function SessionActions({
  branch,
  sessionId,
  checkpointId,
  copyText,
}: {
  branch?: string;
  sessionId?: string;
  checkpointId: string;
  copyText: (text: string) => Promise<void>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {branch !== undefined && (
        <CopyButton
          testId="copy-resume"
          label="Copy resume command"
          value={buildResumeCommand({ branch })}
          copyText={copyText}
          icon={<TerminalIcon className="size-3" />}
          text="Resume"
        />
      )}
      {sessionId !== undefined && (
        <CopyButton
          testId="copy-session-id"
          label="Copy full session id"
          value={sessionId}
          copyText={copyText}
          icon={<CopyIcon className="size-3" />}
          text="Session id"
        />
      )}
      <CopyButton
        testId="copy-checkpoint-id"
        label="Copy full checkpoint id"
        value={checkpointId}
        copyText={copyText}
        icon={<CopyIcon className="size-3" />}
        text="Checkpoint id"
      />
    </div>
  );
}

/**
 * #9 — a small shadcn Button that copies `value` to the clipboard and briefly
 * flips to a checkmark for feedback. Self-contained feedback (no global toaster
 * dependency) keeps this component testable and its footprint minimal.
 */
function CopyButton({
  testId,
  label,
  value,
  copyText,
  icon,
  text,
}: {
  testId: string;
  label: string;
  value: string;
  copyText: (text: string) => Promise<void>;
  icon: React.ReactNode;
  text: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={testId}
              aria-label={label}
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => {
                copyText(value)
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  })
                  .catch(() => {
                    // Copy failed (e.g. no clipboard permission); leave the
                    // button idle. Non-mutating, so nothing to roll back.
                  });
              }}
            >
              {copied ? <CheckIcon className="size-3" /> : icon}
              {text}
            </Button>
          }
        />
        <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function TranscriptView({
  transcript,
  showAll,
  onShowAll,
}: {
  transcript: Transcript;
  showAll: boolean;
  onShowAll: () => void;
}) {
  const total = transcript.items.length;
  const capped = !showAll && total > MAX_VISIBLE_ITEMS;
  const visible = capped
    ? transcript.items.slice(0, MAX_VISIBLE_ITEMS)
    : transcript.items;

  return (
    <div className="flex flex-col gap-3 p-4">
      {/* A clear divider marking where commit metadata ends and the chat
          begins — mirrors the "Session" / "Landing commit" section labels. */}
      <div className="flex items-center gap-2">
        <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Conversation
        </span>
        <span className="h-px flex-1 bg-border/60" />
        <span className="font-mono text-[0.6875rem] text-muted-foreground/70">
          {total} {total === 1 ? "message" : "messages"}
        </span>
      </div>

      {transcript.warnings.length > 0 && (
        <div
          role="status"
          className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground"
        >
          {transcript.warnings.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}

      {visible.map((item, i) => (
        <TranscriptItemView key={i} item={item} />
      ))}

      {capped && (
        <button
          type="button"
          onClick={onShowAll}
          className="self-center rounded-md border border-border px-3 py-1 text-xs text-muted-foreground hover:bg-accent"
        >
          Show all {total} items
        </button>
      )}
    </div>
  );
}

function TranscriptItemView({ item }: { item: TranscriptItem }) {
  if (item.kind === "user") {
    return (
      <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/40 p-3.5">
        <span className="text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-foreground/70">
          User
        </span>
        <p className="whitespace-pre-wrap text-sm leading-relaxed">
          {item.text}
        </p>
      </div>
    );
  }

  if (item.kind === "assistant") {
    return (
      <div className="flex flex-col gap-1.5 border-l-2 border-primary/40 py-1 pl-3.5">
        <span className="text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-primary/80">
          Assistant
        </span>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
          {item.text}
        </p>
      </div>
    );
  }

  if (item.kind === "tool-call") {
    return <ToolCallRow item={item} />;
  }

  // unknown — preserved fail-soft.
  return (
    <div className="rounded-md border border-dashed border-border p-2 text-xs text-muted-foreground">
      <span className="font-medium">Unrecognized item</span>
      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all">
        {item.raw}
      </pre>
    </div>
  );
}

/**
 * A tool call as a compact collapsible row: collapsed shows the tool name + a
 * short summary; expanding reveals the full args + result. Uses the shadcn
 * Collapsible primitive.
 */
function ToolCallRow({ item }: { item: ToolCallTranscriptItem }) {
  return (
    <Collapsible className="rounded-md border border-border">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent">
        <Badge variant="outline" className="font-mono">
          {item.name}
        </Badge>
        {item.summary && (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {item.summary}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-2 border-t border-border p-3">
          {item.toolUseId && (
            <p className="font-mono text-[0.625rem] text-muted-foreground break-all">
              {item.toolUseId}
            </p>
          )}
          {item.argsJson && (
            <div>
              <p className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
                Arguments
              </p>
              <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-2 text-xs">
                {item.argsJson}
              </pre>
            </div>
          )}
          {item.resultJson && (
            <div>
              <p className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
                Result
              </p>
              <pre className="mt-1 overflow-x-auto rounded bg-muted/40 p-2 text-xs">
                {item.resultJson}
              </pre>
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
