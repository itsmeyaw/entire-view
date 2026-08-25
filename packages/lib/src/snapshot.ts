/**
 * Shared domain-snapshot contract for entire-view.
 *
 * This module is the single source of truth for the shape of the data that
 * flows Reader (Seam 1) -> HTTP API (Seam 2) -> React shell (Seam 3). It is
 * imported by BOTH the Bun server and the frontend, so it must stay free of
 * any runtime/platform-specific imports (no `bun:*`, no `node:*`, no DOM).
 *
 * DESIGN: the snapshot is a fail-soft, versioned view over `entire`'s on-disk
 * format (see docs/adr/0001-read-entire-data-directly.md). It must always be
 * serializable to JSON and must degrade gracefully: anything the reader cannot
 * parse is surfaced via `warnings` rather than by throwing or by producing an
 * invalid shape.
 *
 * EXTENSION ROADMAP (keep this contract additive across slices):
 *   - #2 (this slice): empty-but-valid skeleton — `lanes: []`.
 *   - #3: populate `Lane` from committed `entire` data + worktree branches.
 *   - #4: branch-detail fields (timeline, commits-ahead, aggregate stats).
 *   - #5: `Session` list + transcript + token usage.
 *   - #6: diffs + git-as-context (landing commits, touched-file diffs).
 *   - #7: real-time SSE event contract (layered on top of this snapshot).
 *   - #8: `Trail` data in branch detail.
 *   - #9: safe conveniences (resume command, copyable IDs).
 *
 * When extending: prefer ADDING optional fields over changing existing ones,
 * and bump `SNAPSHOT_SCHEMA_VERSION` on any breaking change so the frontend
 * can detect a mismatch.
 */

/**
 * Monotonic schema version for the snapshot contract. Bump on breaking
 * changes. The frontend can compare this against the version it was built
 * against to detect an incompatible server.
 */
export const SNAPSHOT_SCHEMA_VERSION = 1 as const;

/**
 * The top-level payload returned by the Reader and by `GET /api/snapshot`.
 *
 * For this slice `lanes` is always empty; later slices populate it. The
 * top-level metadata (`schemaVersion`, `generatedAt`, `repoRoot`, `warnings`)
 * is stable and every later snapshot carries it.
 */
export interface DomainSnapshot {
  /** Contract version this payload conforms to. See SNAPSHOT_SCHEMA_VERSION. */
  schemaVersion: number;

  /** ISO 8601 timestamp of when this snapshot was produced. */
  generatedAt: string;

  /** Absolute path to the git repository root the snapshot was read from. */
  repoRoot: string;

  /**
   * One entry per active branch (a "Lane" in the domain glossary). Empty when
   * the repo has no `entire` data and no relevant worktree branches. #3 fills
   * this in.
   */
  lanes: Lane[];

  /**
   * Soft-degradation channel. Non-fatal problems encountered while reading
   * (unfamiliar/newer `entire` formats, partially-written files, unreadable
   * refs) are appended here instead of throwing, so a format drift never
   * breaks the whole dashboard. Empty when everything parsed cleanly.
   */
  warnings: string[];
}

/**
 * Live/activity status of a lane.
 *
 * #3 only ever produces `"committed"` (a branch with committed `entire` data)
 * or `"idle"` (a worktree branch with no committed `entire` data yet). The
 * `"live"` value is reserved for #7, which detects in-flight sessions from
 * `.git/entire-sessions/` and promotes a lane to live. `sortLanes` already
 * treats `"live"` as first-class so #7 only has to set the field.
 */
export type LaneStatus = "live" | "idle" | "committed";

/**
 * Token usage rollup for a checkpoint or session. Mirrors `entire`'s on-disk
 * `token_usage` object (snake_case there, camelCase here). All counts are
 * cumulative for the thing they describe.
 */
export interface TokenUsage {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  apiCallCount: number;
  /**
   * Nested rollup for subagent (task) token usage, when `entire` recorded it
   * (`token_usage.subagent_tokens`). Additive (#5): absent for older data.
   */
  subagentTokens?: TokenUsage;
}

/**
 * A condensed view of a committed checkpoint (the dir-level `metadata.json`
 * `CheckpointSummary` on the `entire/checkpoints/v1` branch), trimmed to what
 * a lane card needs. The `id` is shown IN FULL (ULID prefixes are ambiguous —
 * never truncate a ULID from nowhere); use `shortId` for a compact display.
 *
 * #4 will attach richer per-checkpoint detail (files touched, per-session
 * breakdown); #5 will attach the sessions/transcripts. Kept additive.
 */
export interface CheckpointSummary {
  /** Full checkpoint id — either a 26-char ULID or a legacy 12-hex string. */
  id: string;
  /**
   * A display-safe short form of `id` for badges/labels. For 12-hex ids this
   * is the id itself; for ULIDs it is a leading slice purely for display (the
   * full `id` remains authoritative for lookups).
   */
  shortId?: string;
  /** ISO 8601 creation timestamp from the session metadata, if parseable. */
  createdAt?: string;
  /** Checkpoint strategy, e.g. "manual-commit" or "import". */
  strategy?: string;
  /** CLI version that wrote the checkpoint, if present. */
  cliVersion?: string;
  /** Aggregate token usage for the checkpoint, if present. */
  tokenUsage?: TokenUsage;
}

/**
 * A branch lane — the primary organizing unit of the dashboard (one lane per
 * branch with committed `entire` data OR a worktree checkout).
 *
 * #3 populates: branch name, worktree path, entire-data flag, status, latest
 * checkpoint, commits-ahead-of-base, and per-lane soft-degradation warnings.
 *
 * EXTENSION SEAMS (keep additive):
 *   - #4 attaches branch-detail data (timeline, aggregate stats) to a lane.
 *   - #5 attaches `sessions: Session[]` to a lane.
 *   - #7 drives `status` to `"live"` from in-flight session state and re-sorts.
 * Kept as an open interface so later slices add fields without breaking this
 * contract.
 */
export interface Lane {
  /** Branch name this lane represents (e.g. "main", "feature/foo"). */
  branch: string;

  /**
   * Absolute path to the git worktree that has this branch checked out, if
   * any. Undefined for lanes surfaced solely because they carry committed
   * `entire` data (no live worktree checkout).
   */
  worktreePath?: string;

  /** True when commits reachable from this branch carry `entire` metadata. */
  hasEntireData: boolean;

  /**
   * Live/activity status. #3 emits `"committed"` or `"idle"`; #7 will emit
   * `"live"`. Optional so the contract stays additive and #7-unaware readers
   * can ignore it.
   */
  status?: LaneStatus;

  /**
   * The most recent committed checkpoint associated with this branch, if the
   * branch has any parseable `entire` data. Absent for worktree-only lanes.
   */
  latestCheckpoint?: CheckpointSummary;

  /**
   * Number of commits this branch is ahead of its base (merge-base against the
   * repo's default branch). Undefined when the base is indeterminate.
   */
  commitsAhead?: number;

  /** The base branch used to compute `commitsAhead`, if one was resolved. */
  base?: string;

  /**
   * The sessions committed under this lane's latest checkpoint, one entry per
   * numbered session shard (`0/`, `1/`, …). Concurrent sessions on one branch
   * appear as distinct entries. Additive (#5): absent for callers/data that
   * predate session parsing, and populated by the reader when the lane's latest
   * checkpoint has parseable session metadata. Full transcripts are fetched
   * lazily via the session endpoint, not inlined here.
   */
  sessions?: Session[];

  /**
   * Agent-vs-human attribution for this lane's LATEST work, parsed from the
   * landing commit's `Entire-Attribution` trailer (#6). Powers the compact
   * per-lane attribution indicator. Additive: absent when the lane's latest
   * checkpoint commit carries no (parseable) attribution trailer.
   */
  attribution?: Attribution;

  /**
   * Per-lane soft-degradation flags. Populated when this lane's `entire` data
   * was partially unreadable or in an unrecognized/newer format: the lane
   * still renders, but the problem is surfaced here (and mirrored into the
   * snapshot-level `warnings`). Absent/empty when the lane parsed cleanly.
   */
  warnings?: string[];

  /**
   * #7 live: the in-flight session(s) currently running on this branch, read
   * from `.git/entire-sessions/<uuid>.json` in the git COMMON dir. When present
   * and non-empty, the reader promotes `status` to `"live"` and `sortLanes`
   * lifts the lane to the top. Absent for lanes with no in-flight session.
   */
  liveSessions?: LiveSession[];
}

/* ===========================================================================
 * #4 BRANCH DETAIL (master–detail branch panel)
 * ---------------------------------------------------------------------------
 * Additive block owned by #4. These types describe the payload of the
 * branch-detail endpoint (`GET /api/branch/:branch`) and are consumed by the
 * `<BranchDetail>` panel. They are purely additive over the contract above
 * (no existing field changes, no schema-version bump). #5 adds `Session`/
 * transcript types in its own clearly-separated block; keep these two blocks
 * from overlapping.
 * ======================================================================== */

/**
 * A commit on the selected branch that is ahead of its base, with the message
 * and (when present) the `Entire-Checkpoint` trailer linking it to a
 * checkpoint. Used to satisfy "commits-ahead-of-base with their messages".
 */
export interface CommitAhead {
  /** Abbreviated commit hash (git default short sha). */
  shortSha: string;
  /** Full 40-char commit hash. */
  sha: string;
  /** First line of the commit message. */
  subject: string;
  /** ISO 8601 committer timestamp, if parseable. */
  committedAt?: string;
  /** Author name, if available. */
  author?: string;
  /**
   * The checkpoint id from this commit's `Entire-Checkpoint` trailer, if it
   * carries a well-formed one. Links the commit to its checkpoint.
   */
  checkpointId?: string;
}

/**
 * A single entry in a branch's timeline: either a checkpoint (from
 * `entire/checkpoints/v1`) or a commit ahead of the base. Both carry the
 * timestamp used to order the timeline newest-first.
 */
export type TimelineEntry =
  | { kind: "checkpoint"; checkpoint: CheckpointSummary }
  | { kind: "commit"; commit: CommitAhead };

/**
 * Aggregate statistics for a branch, summed across its checkpoints.
 *   - `totalTokens`: element-wise sum of every checkpoint's `token_usage`.
 *   - `filesTouchedCount`: count of DISTINCT files touched across checkpoints.
 *   - `sessionCount`: number of sessions across the branch's checkpoints.
 *   - `checkpointCount`: number of checkpoints associated with the branch.
 */
export interface BranchStats {
  totalTokens: TokenUsage;
  filesTouchedCount: number;
  sessionCount: number;
  checkpointCount: number;
}

/**
 * The full detail for a selected branch (the master–detail "detail" payload).
 * Returned by the Reader's `readBranchDetail` and by `GET /api/branch/:branch`.
 * Fail-soft: a branch whose checkpoint metadata is malformed still yields a
 * valid `BranchDetail` (partial data + `warnings`), never an error.
 */
export interface BranchDetail {
  /** The branch this detail describes. */
  branch: string;
  /** Base branch used to compute commits-ahead, if one was resolved. */
  base?: string;
  /** Commits on `branch` ahead of `base`, newest first, with messages. */
  commitsAhead: CommitAhead[];
  /** Interleaved checkpoints + commits for this branch, newest first. */
  timeline: TimelineEntry[];
  /** Aggregate stats across the branch's checkpoints. */
  stats: BranchStats;
  /**
   * The branch's trail (per-branch runner outputs), when present. Populated by
   * the reader best-effort (#8); absent for branches with no trail data. See
   * the {@link Trail} type below.
   */
  trail?: Trail;
  /** Soft-degradation flags; absent/empty when everything parsed cleanly. */
  warnings?: string[];
}

/* ===========================================================================
 * #8 TRAIL (per-branch, PR-like runner outputs in branch detail)
 * ---------------------------------------------------------------------------
 * Additive block owned by #8. A "Trail" is a per-branch object carrying runner
 * outputs (summary, risk assessment, review findings, security notes) — see
 * the CONTEXT.md "Trail" glossary entry. It is present ONLY when the branch has
 * trail data; branches without it simply omit `BranchDetail.trail`.
 *
 * The reader parses this best-effort and degrades soft on unfamiliar shapes
 * (returns `undefined`/omits + optional warning, NEVER throws), so a format
 * drift never breaks the branch-detail panel. Every field is optional so
 * partial data still yields a valid Trail. Purely additive over the contract
 * above (no existing field changes, no schema-version bump). Kept in its own
 * block, distinct from the #4/#5 blocks, to minimize merge conflict.
 * ======================================================================== */

/**
 * A single review finding on a trail (one agent-native review comment). All
 * fields optional so a partial/unfamiliar finding still surfaces what it can.
 */
export interface TrailReviewFinding {
  /** Short headline for the finding, when present. */
  title?: string;
  /** The finding body / description. */
  body?: string;
  /** Severity label, e.g. "high" | "medium" | "low" (kept as a free string). */
  severity?: string;
  /** Model confidence 0–1, when the runner recorded it. */
  confidence?: number;
  /** File the finding applies to, when scoped to one. */
  filePath?: string;
}

/**
 * A per-branch, PR-like trail carrying runner outputs. Present only when the
 * branch has trail data. Designed for fail-soft partial data: everything is
 * optional, and `raw` preserves the original object so nothing is silently lost
 * when the reader only recognizes some fields.
 */
export interface Trail {
  /** Trail title, when present. */
  title?: string;
  /** Human-readable summary of the trail's work. */
  summary?: string;
  /** Trail status, e.g. "open" | "merged" | "closed" (free string). */
  status?: string;
  /** Overall risk assessment. A short label (e.g. "low"/"medium"/"high"). */
  risk?: string;
  /** Review findings posted to the trail, when present. */
  reviewFindings?: TrailReviewFinding[];
  /** Security notes / observations, when present. */
  securityNotes?: string[];
  /**
   * The raw parsed trail object as read from disk, preserved so unfamiliar or
   * newer fields are never lost even though the structured fields above only
   * capture what this version recognizes.
   */
  raw?: unknown;
}

/* === end #8 trail block ================================================== */

/** A zeroed {@link TokenUsage}, the identity for token aggregation. */
export function emptyTokenUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    apiCallCount: 0,
  };
}

/* === end #4 branch detail block ========================================== */

/* ==========================================================================
 * #5 — Sessions + chat-style transcript (ADDITIVE BLOCK).
 *
 * Everything below is added by issue #5 (session list + transcript). It is
 * purely additive over the #2/#3 contract above. #4 adds its own
 * branch-detail types in a separate block; keep the two blocks distinct to
 * minimize merge conflict.
 *
 * A `Session` is one numbered session shard (`<id[:2]>/<id[2:]>/<index>/`)
 * under a committed checkpoint on `entire/checkpoints/v1`. Its address is the
 * pair (checkpointId, index). The lane carries lightweight `Session` summaries
 * (metadata only); the full `Transcript` is fetched on demand.
 * ==========================================================================
 */

/**
 * Agent-vs-human attribution for a session's committed work. Mirrors `entire`'s
 * `initial_attribution` block. Parsing/derivation detail belongs to #6; #5 only
 * surfaces the fields when present and tolerates their total absence.
 */
export interface Attribution {
  /** Lines attributed to the agent. */
  agentLines?: number;
  /** Lines attributed to the human. */
  humanLines?: number;
  /** Percentage (0–100) of committed lines attributed to the agent. */
  agentPercentage?: number;
  /** Total committed lines the attribution was computed over. */
  totalLines?: number;
}

/**
 * A committed session under a checkpoint — the selectable unit a lane expands
 * into. This is the metadata-only summary carried on `Lane.sessions`; the
 * transcript is fetched separately via {@link Transcript}.
 *
 * IDs are shown IN FULL (session id is a UUID; checkpoint id a ULID or 12-hex)
 * — never truncated, so two concurrent sessions are unambiguous.
 */
export interface Session {
  /** Full checkpoint id this session was condensed under (ULID or 12-hex). */
  checkpointId: string;
  /**
   * Zero-based session index — the numbered shard (`0/`, `1/`, …). Combined
   * with `checkpointId` this is the session's stable address for the API.
   */
  index: number;
  /** Full session id (a UUID), shown verbatim. Absent if metadata lacked it. */
  sessionId?: string;
  /** Agent that produced the session, e.g. "Claude Code". */
  agent?: string;
  /** Model identifier, when recorded. */
  model?: string;
  /** Checkpoint strategy, e.g. "manual-commit" or "import". */
  strategy?: string;
  /** ISO 8601 creation timestamp, when parseable. */
  createdAt?: string;
  /** ISO 8601 completion timestamp, when recorded. */
  completedAt?: string;
  /** Recorded human contributor, when the format supplies one. */
  contributor?: string;
  /** Full token breakdown for the session, when present. */
  tokenUsage?: TokenUsage;
  /** Files this session touched (merged list from metadata), when present. */
  filesTouched?: string[];
  /** Agent-vs-human attribution, when present (parsing detail is #6). */
  attribution?: Attribution;
  /** Per-session soft-degradation flags (unparseable/unknown metadata). */
  warnings?: string[];
  /** Best-effort recorded prompt/intent metadata for deterministic display titles. */
  prompt?: string;
  intent?: string;
}

/** Discriminant for the ordered blocks that make up a chat-style transcript. */
export type TranscriptItemKind =
  | "user"
  | "assistant"
  | "tool-call"
  | "unknown";

/** A user-prompt block in the transcript. */
export interface UserTranscriptItem {
  kind: "user";
  /** Concatenated text of the user's message. */
  text: string;
  /** ISO 8601 timestamp, when the line carried one. */
  ts?: string;
}

/** An assistant-message block in the transcript. */
export interface AssistantTranscriptItem {
  kind: "assistant";
  /** Concatenated assistant prose (tool calls are separated out). */
  text: string;
  /** ISO 8601 timestamp, when the line carried one. */
  ts?: string;
}

/**
 * A tool call the agent made, rendered as a collapsible row (name + short
 * summary) that expands to full args + result. `argsJson`/`resultJson` are
 * pre-serialized so the frontend never has to re-encode arbitrary payloads.
 * File-edit tools (Edit/Write) still arrive as tool-call items here; #6 layers
 * diff FORMATTING on top of this structure — #5 only structures the data.
 */
export interface ToolCallTranscriptItem {
  kind: "tool-call";
  /** Tool name, e.g. "Bash", "Edit", "Write". */
  name: string;
  /** Tool-use id, when present. */
  toolUseId?: string;
  /** A short one-line summary for the collapsed row (best-effort). */
  summary?: string;
  /** Pretty-printed JSON of the tool arguments (input), when present. */
  argsJson?: string;
  /** Pretty-printed JSON (or text) of the tool result, when present. */
  resultJson?: string;
  /** ISO 8601 timestamp, when the line carried one. */
  ts?: string;
}

/**
 * An unrecognized transcript line, preserved fail-soft rather than dropped or
 * thrown on. Carries the raw text so nothing is silently lost.
 */
export interface UnknownTranscriptItem {
  kind: "unknown";
  /** The raw line (or a best-effort description) that could not be classified. */
  raw: string;
}

/** One ordered block in a chat-style transcript. */
export type TranscriptItem =
  | UserTranscriptItem
  | AssistantTranscriptItem
  | ToolCallTranscriptItem
  | UnknownTranscriptItem;

/**
 * A session's reassembled, chat-style transcript plus its metadata. Returned by
 * the session endpoint. `items` are already ordered and segmented (compact
 * offset honored, chunks reassembled); the frontend renders them directly.
 */
export interface Transcript {
  /** The session this transcript belongs to (metadata summary). */
  session: Session;
  /** Ordered chat-style blocks. */
  items: TranscriptItem[];
  /** Soft-degradation flags collected while parsing the transcript. */
  warnings: string[];
}

/* ==========================================================================
 * #7 — Real-time live sessions (ADDITIVE BLOCK).
 *
 * Everything below is added by issue #7 (real-time SSE updates). It is purely
 * additive over the #2–#6 contract above (no existing field changes, no
 * schema-version bump). A `LiveSession` is an IN-FLIGHT session tracked in
 * `.git/entire-sessions/<uuid>.json` in the git COMMON dir (shared across all
 * worktrees), as distinct from the committed {@link Session} shards on
 * `entire/checkpoints/v1`. The reader maps each live session to its `branch`,
 * promotes that lane's `status` to `"live"`, and attaches the live session(s)
 * via {@link Lane.liveSessions} so the dashboard can render live progress
 * (current turn, what the agent is doing, files being touched).
 *
 * This block is the reader/API half of #7; the SSE event contract that streams
 * fresh snapshots to the client is documented on the `/api/events` route in
 * `server/server.ts` and mirrored in `lib/events.ts`.
 * ==========================================================================
 */

/**
 * An in-flight ("live") agent session, read from a session-state file at
 * `<git-common-dir>/entire-sessions/<uuid>.json`. Mirrors the on-disk state
 * (snake_case there, camelCase here), trimmed to what a lane needs to show
 * live progress. All fields beyond `sessionId` are optional so a partial /
 * older state file still yields a valid `LiveSession` (fail-soft).
 */
export interface LiveSession {
  /** Full session id (a UUID) — the `session_id` field, else the file's uuid. */
  sessionId: string;
  /**
   * Branch this session is running on (the `branch` field — the branch HEAD
   * pointed at on the session's last turn). Undefined for older state files
   * that predate the field; such a session cannot be attached to a lane.
   */
  branch?: string;
  /** Lifecycle phase, e.g. "active" / "idle" (the `phase` field). */
  phase?: string;
  /** Current turn id (`turn_id`) — changes as the agent takes new turns. */
  turnId?: string;
  /** The most recent user prompt (`last_prompt`), best-effort/truncated. */
  lastPrompt?: string;
  /** ISO 8601 time of the last interaction (`last_interaction_time`). */
  lastInteractionTime?: string;
  /** ISO 8601 session start time (`started_at`). */
  startedAt?: string;
  /** Agent that owns the session, e.g. "Claude Code" (`agent_type`). */
  agentType?: string;
  /** Absolute worktree path this session runs in (`worktree_path`). */
  worktreePath?: string;
  /** Number of checkpoints condensed so far this session (`checkpoint_count`). */
  checkpointCount?: number;
  /** Files touched so far this session (`files_touched`), when present. */
  filesTouched?: string[];
  /** Live cumulative token usage for the session (`token_usage`), when present. */
  tokenUsage?: TokenUsage;
}

/** The fixed local repository identity shown by the Project shell. */
export interface Project {
  name: string;
  repoRoot: string;
  remote?: { owner: string; name: string };
}

/** Read-only technical context used to explain a degraded local Project. */
export interface ProjectDiagnostics {
  repoPath: string;
  remote?: string;
  branch?: string;
  worktrees: { path: string; branch?: string }[];
  formatVersions: string[];
  refresh: { state: "connected" | "reconnecting" | "unavailable"; lastRefreshedAt?: string };
  warnings: { entity: string; identifiers: string[]; message: string }[];
}

/** A single repository event stream payload. Revisions increase for this server process. */
export interface ProjectChange {
  revision: number;
  scopes: ("project" | "sessions" | "snapshot")[];
  at: number;
}

/** A ref that reaches a logical session, plus its checked-out worktree when known. */
export interface BranchContext {
  /** Short local or remote ref name; absent for a detached worktree. */
  ref?: string;
  /** Absolute worktree path when this context is checked out locally. */
  worktreePath?: string;
}

/** A repository-wide projection of one or more checkpoint-scoped segments. */
export interface LogicalSession {
  /** Exact session ID, or the stable `checkpointId:index` anonymous identity. */
  id: string;
  /** Original non-empty entire session id; absent for anonymous segments. */
  sessionId?: string;
  title: string;
  agent?: string;
  model?: string;
  branchContexts: BranchContext[];
  checkpointCount: number;
  status: "committed" | "live";
  degraded: boolean;
  segments: Session[];
}

/** A checkpoint boundary projected onto a canonical logical-session transcript. */
export interface SessionTimelineMarker {
  kind: "checkpoint" | "landing-commit";
  checkpointId: string;
  /** The item index after which this marker belongs, when the boundary is known. */
  afterItem: number;
  /** False means the reader retained the marker but could not prove its position. */
  positioned: boolean;
  label: string;
}

/** One independently inspectable, committed logical Session. */
export interface CanonicalSession {
  sessionId: string;
  title: string;
  transcript: Transcript;
  markers: SessionTimelineMarker[];
  checkpointCount: number;
  agents: string[];
  models: string[];
  warnings: string[];
}

/* === end #7 live sessions block ========================================== */

/* ==========================================================================
 * #6 — Diffs + git-as-context (landing commit for the entire story).
 *
 * ADDITIVE BLOCK owned by #6. These types describe the payload of the
 * landing-commit endpoint (`GET /api/commit/:checkpointId` -> LandingCommit)
 * consumed by <SessionDetail>/<DiffView>. Purely additive over the contract
 * above (no existing field changes, no schema-version bump).
 *
 * SCOPE: this surfaces git ONLY where it enriches the entire story — the
 * checkpoint's LANDING COMMIT (the user commit whose `Entire-Checkpoint`
 * trailer matches), its `Entire-*` trailers, its base->HEAD relation, and its
 * touched-file diffs. It is deliberately NOT a general commit-graph/DAG browser
 * or an arbitrary-diff explorer.
 * ==========================================================================
 */

/**
 * The `Entire-*` trailers carried on a landing commit, linking the git commit
 * back to the entire story. All optional/fail-soft: a commit may carry any
 * subset. `attribution` is the raw `Entire-Attribution` trailer VALUE (parsed
 * form lives on {@link LandingCommit.attribution}).
 */
export interface LandingCommitTrailers {
  /** `Entire-Checkpoint` — the checkpoint id this commit landed. */
  checkpoint?: string;
  /** `Entire-Session` — the session id. */
  session?: string;
  /** `Entire-Strategy` — e.g. "manual-commit", "import". */
  strategy?: string;
  /** `Entire-Agent` — the agent that produced the work. */
  agent?: string;
  /** Raw `Entire-Attribution` trailer value, e.g. "73% agent (146/200 lines)". */
  attribution?: string;
}

/** A single contiguous line in a file diff, classified for special rendering. */
export type DiffLineKind = "added" | "removed" | "context";

/** One line inside a {@link DiffHunk}, tagged so the UI can color it. */
export interface DiffLine {
  kind: DiffLineKind;
  /** The line content WITHOUT the leading +/-/space marker. */
  content: string;
}

/** One `@@ ... @@` hunk of a file diff. */
export interface DiffHunk {
  /** The raw `@@ -a,b +c,d @@` header (section heading kept for context). */
  header: string;
  /** The classified lines of this hunk, in order. */
  lines: DiffLine[];
}

/**
 * The structured diff of a single file touched by the landing commit. `status`
 * mirrors git's rename/add/delete/modify classification when derivable.
 */
export interface FileDiff {
  /** Path of the file (new path for renames/adds). */
  path: string;
  /** Old path, when the file was renamed. */
  oldPath?: string;
  /** Change kind, best-effort from the diff header. */
  status: "added" | "deleted" | "modified" | "renamed";
  /** Parsed hunks. Empty for binary files or pure renames with no content change. */
  hunks: DiffHunk[];
  /** True when git reported the file as binary (no textual hunks). */
  binary?: boolean;
  /** Count of added lines across hunks (convenience for a compact stat). */
  addedLines: number;
  /** Count of removed lines across hunks. */
  removedLines: number;
}

/**
 * The landing commit for a checkpoint: the user commit whose `Entire-Checkpoint`
 * trailer matches, presented AS CONTEXT for the entire story. Returned by the
 * reader's `readLandingCommit` and by `GET /api/commit/:checkpointId`.
 *
 * Fail-soft: undefined from the reader when no matching commit exists; when
 * present, missing pieces (trailers, base relation) are simply absent.
 */
export interface LandingCommit {
  /** The checkpoint id this landing commit was resolved for. */
  checkpointId: string;
  /** Full 40-char commit sha. */
  sha: string;
  /** Abbreviated commit sha. */
  shortSha: string;
  /** First line of the commit message. */
  subject: string;
  /** Full commit message body (including the trailer block). */
  message: string;
  /** ISO 8601 committer timestamp, when parseable. */
  committedAt?: string;
  /** Author name, when available. */
  author?: string;
  /** Parsed `Entire-*` trailers. */
  trailers: LandingCommitTrailers;
  /** Attribution parsed from the `Entire-Attribution` trailer, when present. */
  attribution?: Attribution;
  /** The base branch the containing branch relates to, when resolved. */
  base?: string;
  /** How many commits the branch HEAD is ahead of `base`, when computable. */
  commitsAhead?: number;
  /** Per-file diffs, scoped to the files this commit touched. */
  files: FileDiff[];
  /** Soft-degradation flags; absent/empty when everything parsed cleanly. */
  warnings?: string[];
}

/* === end #6 git-as-context block ========================================= */

/**
 * Factory for the empty-but-valid snapshot. Used by the Reader when a repo has
 * no `entire` data, and as the canonical "empty state" shape for tests and the
 * frontend. Callers supply the resolved repo root; timestamp defaults to now.
 */
export function emptySnapshot(
  repoRoot: string,
  generatedAt: string = new Date().toISOString(),
): DomainSnapshot {
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt,
    repoRoot,
    lanes: [],
    warnings: [],
  };
}
