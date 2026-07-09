/**
 * Branch detail (Seam 1 internals) — #4.
 *
 * Computes the master–detail "detail" payload for a selected branch:
 *   - the commits it is ahead of its base, with their messages + linked
 *     checkpoint ids (`git log <base>..<branch>`),
 *   - a timeline interleaving those commits with the branch's checkpoints,
 *   - aggregate stats (summed token usage, distinct files-touched count,
 *     session count, checkpoint count) across the branch's checkpoints.
 *
 * Checkpoints are associated to a branch via `Entire-Checkpoint` trailers on
 * its reachable commits (a checkpoint id is a 26-char ULID or a 12-hex string).
 * Their metadata lives on the `entire/checkpoints/v1` branch, sharded at
 * `<id[:2]>/<id[2:]>` — the same layout lane discovery reads.
 *
 * Read-only and fail-soft: it shells out to `git` for READS only and NEVER
 * throws for `entire`-format problems — a branch with malformed checkpoint
 * metadata still yields a valid `BranchDetail` (partial data + `warnings`).
 * See docs/adr/0001-read-entire-data-directly.md.
 */

import type {
  BranchDetail,
  CheckpointSummary,
  CommitAhead,
  TimelineEntry,
  TokenUsage,
} from "@/shared/snapshot";
import { emptyTokenUsage } from "@/shared/snapshot";
import {
  isCheckpointId,
  parseCheckpointSummary,
  shardPath,
  shortCheckpointId,
} from "./checkpoint";
import { resolveDefaultBranch, runGit } from "./discovery";
// #8: per-branch trail (runner outputs) is read best-effort and attached below.
import { readTrail } from "./trail";

/** The internal branch holding committed checkpoints. */
const CHECKPOINTS_BRANCH = "entire/checkpoints/v1";

/** Record + unit separators for machine-parsing `git log` output. */
const RS = "\x1e";
const US = "\x1f";

/** Trailer that links a user commit to a checkpoint id. */
const CHECKPOINT_TRAILER_RE = /^Entire-Checkpoint:\s*(\S+)\s*$/im;

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Element-wise add of two token-usage rollups. */
function addTokens(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    apiCallCount: a.apiCallCount + b.apiCallCount,
  };
}

/**
 * List commits on `branch` ahead of `base`, newest first, each with its
 * message and (when present) linked checkpoint id. When `base` is undefined or
 * equal to `branch`, there is nothing ahead — returns `[]`.
 */
async function readCommitsAhead(
  repoRoot: string,
  base: string | undefined,
  branch: string,
): Promise<CommitAhead[]> {
  if (base === undefined || base === branch) return [];
  const res = await runGit(repoRoot, [
    "log",
    `--format=%H${US}%h${US}%cI${US}%an${US}%s${US}%B${RS}`,
    `${base}..${branch}`,
  ]);
  if (!res.ok) return [];

  const commits: CommitAhead[] = [];
  for (const record of res.stdout.split(RS)) {
    const trimmed = record.replace(/^\n+/, "");
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(US);
    if (parts.length < 6) continue;
    const [sha, shortSha, committedAt, author, subject] = parts;
    const body = parts.slice(5).join(US);

    const commit: CommitAhead = {
      sha: sha.trim(),
      shortSha: shortSha.trim(),
      subject: subject,
    };
    if (committedAt.trim().length > 0) commit.committedAt = committedAt.trim();
    if (author.trim().length > 0) commit.author = author.trim();

    const match = CHECKPOINT_TRAILER_RE.exec(body);
    if (match && isCheckpointId(match[1])) commit.checkpointId = match[1];

    commits.push(commit);
  }
  return commits;
}

/**
 * Collect the checkpoint ids associated with `branch`, newest first, by
 * scanning ALL reachable commits for `Entire-Checkpoint` trailers. Deduped,
 * preserving first-seen (newest) order.
 */
async function readAssociatedCheckpointIds(
  repoRoot: string,
  branch: string,
): Promise<string[]> {
  const res = await runGit(repoRoot, ["log", `--format=%B${RS}`, branch]);
  if (!res.ok) return [];

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const body of res.stdout.split(RS)) {
    const match = CHECKPOINT_TRAILER_RE.exec(body);
    if (match && isCheckpointId(match[1]) && !seen.has(match[1])) {
      seen.add(match[1]);
      ids.push(match[1]);
    }
  }
  return ids;
}

/** Aggregation fields extracted from a checkpoint's dir-level metadata. */
interface CheckpointAggregate {
  summary: CheckpointSummary;
  filesTouched: string[];
  sessionCount: number;
}

/**
 * Read + parse one checkpoint's dir-level metadata (and session-0 metadata for
 * `createdAt`) into a summary plus aggregation fields. Fail-soft: returns
 * `undefined` when the metadata is missing or unparseable, so the caller can
 * warn and keep going.
 */
async function readCheckpoint(
  repoRoot: string,
  id: string,
): Promise<CheckpointAggregate | undefined> {
  const shard = shardPath(id);
  const dirMeta = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${shard}/metadata.json`,
  ]);
  if (!dirMeta.ok) return undefined;

  const summary = parseCheckpointSummary(dirMeta.stdout, id);
  if (!summary) return undefined;

  // Re-parse the raw JSON for the aggregation-only fields the trimmed summary
  // does not carry (files_touched, sessions[]).
  let filesTouched: string[] = [];
  let sessionCount = 0;
  try {
    const parsed: unknown = JSON.parse(dirMeta.stdout);
    if (isRecord(parsed)) {
      if (Array.isArray(parsed.files_touched)) {
        filesTouched = parsed.files_touched.filter(
          (f): f is string => typeof f === "string",
        );
      }
      if (Array.isArray(parsed.sessions)) {
        sessionCount = parsed.sessions.length;
      }
    }
  } catch {
    // Should not happen (parseCheckpointSummary already validated JSON), but
    // stay soft: leave aggregation fields at their zero defaults.
  }

  // Best-effort createdAt from the first session's metadata.
  const sessionMeta = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${shard}/0/metadata.json`,
  ]);
  if (sessionMeta.ok) {
    try {
      const parsed: unknown = JSON.parse(sessionMeta.stdout);
      if (
        isRecord(parsed) &&
        typeof parsed.created_at === "string"
      ) {
        summary.createdAt = parsed.created_at;
      }
    } catch {
      // ignore — createdAt stays undefined
    }
  }

  return { summary, filesTouched, sessionCount };
}

/** Order timeline entries newest-first by their timestamp (missing → oldest). */
function entryTime(entry: TimelineEntry): number {
  const iso =
    entry.kind === "checkpoint"
      ? entry.checkpoint.createdAt
      : entry.commit.committedAt;
  if (!iso) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * Read the {@link BranchDetail} for `branch`: base + commits-ahead (with
 * messages), an interleaved checkpoint/commit timeline (newest first), and
 * aggregate stats summed across the branch's checkpoints.
 *
 * Read-only and fail-soft — never throws for `entire`-format problems.
 */
export async function readBranchDetail(
  repoRoot: string,
  branch: string,
): Promise<BranchDetail> {
  const warnings: string[] = [];

  const base = await resolveDefaultBranch(repoRoot);
  const commitsAhead = await readCommitsAhead(repoRoot, base, branch);
  const checkpointIds = await readAssociatedCheckpointIds(repoRoot, branch);

  let totalTokens = emptyTokenUsage();
  const distinctFiles = new Set<string>();
  let sessionCount = 0;
  const checkpointEntries: TimelineEntry[] = [];

  for (const id of checkpointIds) {
    const cp = await readCheckpoint(repoRoot, id);
    if (!cp) {
      warnings.push(
        `branch "${branch}": checkpoint ${id} metadata missing or unparseable on ${CHECKPOINTS_BRANCH}`,
      );
      // Still surface the checkpoint in the timeline with a minimal summary.
      checkpointEntries.push({
        kind: "checkpoint",
        checkpoint: { id, shortId: shortCheckpointId(id) },
      });
      continue;
    }
    if (cp.summary.tokenUsage) {
      totalTokens = addTokens(totalTokens, cp.summary.tokenUsage);
    }
    for (const f of cp.filesTouched) distinctFiles.add(f);
    sessionCount += cp.sessionCount;
    checkpointEntries.push({ kind: "checkpoint", checkpoint: cp.summary });
  }

  const timeline: TimelineEntry[] = [
    ...checkpointEntries,
    ...commitsAhead.map(
      (commit): TimelineEntry => ({ kind: "commit", commit }),
    ),
  ].sort((a, b) => entryTime(b) - entryTime(a));

  // #8: attach the branch's trail (runner outputs), best-effort. Absent for
  // branches with no trail data; a present-but-unparseable trail records a
  // warning and is omitted. Never throws.
  const trail = await readTrail(repoRoot, branch, (message) =>
    warnings.push(message),
  );

  const detail: BranchDetail = {
    branch,
    commitsAhead,
    timeline,
    stats: {
      totalTokens,
      filesTouchedCount: distinctFiles.size,
      sessionCount,
      checkpointCount: checkpointIds.length,
    },
  };
  if (base !== undefined) detail.base = base;
  if (trail !== undefined) detail.trail = trail;
  if (warnings.length > 0) detail.warnings = warnings;

  return detail;
}
