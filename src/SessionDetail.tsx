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
  fetchSessionTranscript as defaultFetchSessionTranscript,
  openFileInEditor as defaultOpenFileInEditor,
} from "@/lib/api";
import { copyText as defaultCopyText } from "@/lib/clipboard";
import { buildResumeCommand } from "@/lib/resume-command";
import type {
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
  branch,
  copyText = defaultCopyText,
  openFile = defaultOpenFileInEditor,
}: SessionDetailProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [showAll, setShowAll] = useState(false);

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
  }, [checkpointId, index, fetchTranscript]);

  // Prefer the freshly-fetched session metadata; fall back to the prop.
  const meta =
    state.status === "ready" ? state.transcript.session : session;

  return (
    <section
      data-testid="session-detail"
      className="flex h-full min-h-0 flex-col"
    >
      <SessionMetadata
        checkpointId={checkpointId}
        index={index}
        session={meta}
        branch={branch}
        copyText={copyText}
        openFile={openFile}
      />
      <Separator />
      {state.status === "loading" && (
        <p className="p-4 text-sm text-muted-foreground">Loading transcript…</p>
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
    <header className="flex flex-col gap-2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        {session?.agent && <Badge variant="secondary">{session.agent}</Badge>}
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
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-3 p-4">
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
    </ScrollArea>
  );
}

function TranscriptItemView({ item }: { item: TranscriptItem }) {
  if (item.kind === "user") {
    return (
      <div className="flex flex-col gap-1 rounded-md border border-border bg-muted/30 p-3">
        <span className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
          User
        </span>
        <p className="whitespace-pre-wrap text-sm">{item.text}</p>
      </div>
    );
  }

  if (item.kind === "assistant") {
    return (
      <div className="flex flex-col gap-1 rounded-md p-3">
        <span className="text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
          Assistant
        </span>
        <p className="whitespace-pre-wrap text-sm">{item.text}</p>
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
