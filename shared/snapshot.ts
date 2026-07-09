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
   * Per-lane soft-degradation flags. Populated when this lane's `entire` data
   * was partially unreadable or in an unrecognized/newer format: the lane
   * still renders, but the problem is surfaced here (and mirrored into the
   * snapshot-level `warnings`). Absent/empty when the lane parsed cleanly.
   */
  warnings?: string[];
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
  /** Soft-degradation flags; absent/empty when everything parsed cleanly. */
  warnings?: string[];
}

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
