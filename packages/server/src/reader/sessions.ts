/**
 * Session + transcript reader (Seam 1 internals, #5).
 *
 * Reads committed sessions and their chat-style transcripts from the
 * `entire/checkpoints/v1` branch, shelling out to `git` for READS only (never
 * writes to refs, `.git/entire-sessions`, or checkpoints). See
 * `entire-cli/docs/architecture/sessions-and-checkpoints.md`.
 *
 * ADDRESSING: a session is addressed by the pair (checkpointId, index). Its
 * files live at `<id[:2]>/<id[2:]>/<index>/` on the checkpoints branch:
 *   - `metadata.json`      — session-level metadata (parsed into {@link Session})
 *   - `full.jsonl`(+.NNN)  — the raw transcript, possibly chunked
 *   - `transcript.jsonl`   — the compacted transcript (sliced at compactStart)
 *
 * We prefer the compacted `transcript.jsonl` (honoring `compact_transcript_start`)
 * and fall back to the reassembled `full.jsonl` chunks. Everything is FAIL-SOFT:
 * a missing/unparseable shard yields empty results plus a warning, never a throw.
 */

import type {
  Attribution,
  Lane,
  Session,
  TokenUsage,
  Transcript,
} from "@entire-view/lib";
import { isCheckpointId, shardPath } from "./checkpoint";
import {
  parseTranscript,
  reassembleChunks,
  type TranscriptChunk,
} from "./transcript";

const CHECKPOINTS_BRANCH = "entire/checkpoints/v1";
const GIT_READ_CONCURRENCY = 4;

/** Record + unit separators for machine-parsing `git log` output. */
const RS = "\x1e";

/** Trailer that links a user commit to a checkpoint id. */
const CHECKPOINT_TRAILER_RE = /^Entire-Checkpoint:\s*(\S+)\s*$/im;

/** Result of a fail-soft git invocation. */
interface GitResult {
  ok: boolean;
  stdout: string;
}

/** Run a read-only git command in `repoRoot`; never throws. */
async function runGit(repoRoot: string, args: string[]): Promise<GitResult> {
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "ignore",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return { ok: exitCode === 0, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Coerce a JSON number field to a finite number, or undefined. */
function optNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Coerce to a finite number, defaulting to 0. */
function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Parse a `token_usage` object (recursively for `subagent_tokens`). */
function parseTokenUsage(value: unknown): TokenUsage | undefined {
  if (!isRecord(value)) return undefined;
  const usage: TokenUsage = {
    inputTokens: num(value.input_tokens),
    cacheCreationTokens: num(value.cache_creation_tokens),
    cacheReadTokens: num(value.cache_read_tokens),
    outputTokens: num(value.output_tokens),
    apiCallCount: num(value.api_call_count),
  };
  const sub = parseTokenUsage(value.subagent_tokens);
  if (sub) usage.subagentTokens = sub;
  return usage;
}

/**
 * Parse an `initial_attribution` block into our {@link Attribution}. Only
 * surfaces the fields we can read; #6 owns deeper attribution derivation.
 * `humanLines` sums `human_added` + `human_modified` when present.
 */
function parseAttribution(value: unknown): Attribution | undefined {
  if (!isRecord(value)) return undefined;
  const attribution: Attribution = {};
  const agentLines = optNum(value.agent_lines);
  if (agentLines !== undefined) attribution.agentLines = agentLines;

  const humanAdded = optNum(value.human_added);
  const humanModified = optNum(value.human_modified);
  if (humanAdded !== undefined || humanModified !== undefined) {
    attribution.humanLines = (humanAdded ?? 0) + (humanModified ?? 0);
  }

  const pct = optNum(value.agent_percentage);
  if (pct !== undefined) attribution.agentPercentage = pct;

  const total = optNum(value.total_committed);
  if (total !== undefined) attribution.totalLines = total;

  return Object.keys(attribution).length > 0 ? attribution : undefined;
}

/**
 * Parse a session-level `metadata.json` blob into a {@link Session} summary.
 * Fail-soft: returns undefined only when the JSON itself is unparseable; a
 * valid-but-partial object still yields a session (id falling back to `shardId`).
 */
export function parseSessionMetadata(
  raw: string,
  shardId: string,
  index: number,
): Session | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;

  // The tree location is authoritative: metadata can be partially written or
  // contradictory, but it cannot relocate a segment outside the shard read.
  const checkpointId = shardId;

  const session: Session = { checkpointId, index };

  if (typeof parsed.session_id === "string") session.sessionId = parsed.session_id;
  if (typeof parsed.agent === "string") session.agent = parsed.agent;
  if (typeof parsed.model === "string" && parsed.model.length > 0) {
    session.model = parsed.model;
  }
  if (typeof parsed.strategy === "string") session.strategy = parsed.strategy;
  if (typeof parsed.created_at === "string") session.createdAt = parsed.created_at;
  for (const field of ["completed_at", "ended_at", "finished_at"] as const) {
    if (typeof parsed[field] === "string") { session.completedAt = parsed[field]; break; }
  }
  for (const field of ["contributor", "user", "author"] as const) {
    if (typeof parsed[field] === "string" && parsed[field].trim()) { session.contributor = parsed[field].trim(); break; }
  }
  for (const field of ["first_prompt", "initial_prompt", "last_prompt", "prompt"] as const) {
    if (typeof parsed[field] === "string" && parsed[field].trim()) {
      session.prompt = parsed[field].trim();
      break;
    }
  }
  if (typeof parsed.intent === "string" && parsed.intent.trim()) session.intent = parsed.intent.trim();
  if (Array.isArray(parsed.files_touched)) {
    session.filesTouched = parsed.files_touched.filter(
      (f): f is string => typeof f === "string",
    );
  }
  const tokenUsage = parseTokenUsage(parsed.token_usage);
  if (tokenUsage) session.tokenUsage = tokenUsage;

  const attribution = parseAttribution(parsed.initial_attribution);
  if (attribution) session.attribution = attribution;

  return session;
}

/**
 * The `compact_transcript_start` line offset from a session metadata blob, if
 * present and non-negative. Absent/invalid => undefined (legacy, read from 0).
 */
function readCompactStart(raw: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const n = optNum(parsed.compact_transcript_start);
      if (n !== undefined && n >= 0) return n;
    }
  } catch {
    // ignore — treated as absent
  }
  return undefined;
}

/**
 * List the numbered session indices under a checkpoint shard by inspecting the
 * tree at `<shard>/`. Returns sorted ascending indices; empty when the shard is
 * missing.
 */
async function listSessionIndices(
  repoRoot: string,
  shard: string,
): Promise<number[]> {
  const res = await runGit(repoRoot, [
    "ls-tree",
    "--name-only",
    `${CHECKPOINTS_BRANCH}:${shard}`,
  ]);
  if (!res.ok) return [];
  const indices: number[] = [];
  for (const entry of res.stdout.split("\n")) {
    const name = entry.trim();
    if (/^\d+$/.test(name)) indices.push(Number.parseInt(name, 10));
  }
  return indices.sort((a, b) => a - b);
}

/** Read the session metadata blob for (checkpointId, index). */
async function readSessionMeta(
  repoRoot: string,
  checkpointId: string,
  index: number,
): Promise<Session | undefined> {
  const shard = shardPath(checkpointId);
  const res = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${shard}/${index}/metadata.json`,
  ]);
  if (!res.ok) return undefined;
  return parseSessionMetadata(res.stdout, checkpointId, index);
}

async function mapWithConcurrency<T, R>(
  values: T[],
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(GIT_READ_CONCURRENCY, values.length) },
      async () => {
        while (next < values.length) {
          const index = next++;
          results[index] = await map(values[index]);
        }
      },
    ),
  );
  return results;
}

/** The lanes discovered for a repo, plus any snapshot-level warnings. */
export interface ReadSessionsResult {
  sessions: Session[];
  warnings: string[];
}

/**
 * Read all committed sessions under `checkpointId` (metadata only — the
 * transcript is fetched separately via {@link readSessionTranscript}).
 * Concurrent sessions appear as distinct entries in ascending index order.
 * Fail-soft: any missing/unparseable shard is skipped with a warning.
 */
export async function readSessions(
  repoRoot: string,
  checkpointId: string,
): Promise<ReadSessionsResult> {
  const warnings: string[] = [];
  const shard = shardPath(checkpointId);
  const indices = await listSessionIndices(repoRoot, shard);

  if (indices.length === 0) {
    warnings.push(
      `checkpoint ${checkpointId}: no sessions found on ${CHECKPOINTS_BRANCH}`,
    );
    return { sessions: [], warnings };
  }

  const sessions: Session[] = [];
  const parsed = await mapWithConcurrency(indices, async (index) => ({
    index,
    session: await readSessionMeta(repoRoot, checkpointId, index),
  }));
  for (const { index, session } of parsed) {
    if (session) {
      sessions.push(session);
    } else {
      warnings.push(
        `checkpoint ${checkpointId} session ${index}: metadata unparseable (unrecognized/newer format)`,
      );
    }
  }
  return { sessions, warnings };
}

/**
 * Collect the checkpoint ids a branch references, newest first, by scanning ALL
 * its reachable commits for `Entire-Checkpoint` trailers. Deduped, preserving
 * first-seen (newest) order. Fail-soft: an unreadable log yields `[]`.
 *
 * Mirrors `branch-detail.ts`'s `readAssociatedCheckpointIds` so the lane roster
 * and the branch-detail timeline agree on which checkpoints belong to a branch.
 */
async function readBranchCheckpointIds(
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

/**
 * Attach session summaries to each lane, so the frontend can expand a lane into
 * its sessions without a second round-trip. Surfaces sessions from EVERY
 * checkpoint the branch references (not just the latest), newest checkpoint
 * first, so past sessions stay observable. Mutates the lanes in place (setting
 * `lane.sessions`) and returns any soft-degradation warnings collected.
 *
 * A lane whose branch references no checkpoints falls back to its
 * `latestCheckpoint` (e.g. checkpoint-only lanes with no worktree/branch to
 * scan). Lanes with neither are left untouched. Fail-soft: a lane whose sessions
 * cannot be read keeps rendering; the problem is mirrored onto `lane.warnings`.
 */
export async function enrichLanesWithSessions(
  repoRoot: string,
  lanes: Lane[],
): Promise<string[]> {
  const warnings: string[] = [];
  const sessionsByCheckpoint = new Map<string, Promise<ReadSessionsResult>>();
  const readCheckpointSessions = (checkpointId: string) => {
    let result = sessionsByCheckpoint.get(checkpointId);
    if (!result) {
      result = readSessions(repoRoot, checkpointId);
      sessionsByCheckpoint.set(checkpointId, result);
    }
    return result;
  };
  for (const lane of lanes) {
    // Prefer scanning the branch for all its checkpoints; fall back to the
    // lane's latest checkpoint when the branch yields none (or isn't scannable).
    const branchIds = await readBranchCheckpointIds(repoRoot, lane.branch);
    const checkpointIds =
      branchIds.length > 0
        ? branchIds
        : lane.latestCheckpoint?.id !== undefined
          ? [lane.latestCheckpoint.id]
          : [];
    if (checkpointIds.length === 0) continue;

    const allSessions: Session[] = [];
    const results = await mapWithConcurrency(checkpointIds, (checkpointId) =>
      readCheckpointSessions(checkpointId),
    );
    for (const { sessions, warnings: sessionWarnings } of results) {
      allSessions.push(...sessions);
      if (sessionWarnings.length > 0) {
        lane.warnings = [...(lane.warnings ?? []), ...sessionWarnings];
        warnings.push(...sessionWarnings);
      }
    }
    if (allSessions.length > 0) lane.sessions = allSessions;
  }
  return warnings;
}

/**
 * Read + parse a single session's chat-style transcript, reassembling chunked
 * `full.jsonl` and honoring `compact_transcript_start`.
 *
 * Source preference: the compacted `transcript.jsonl` (sliced at
 * `compact_transcript_start`) when present, else the reassembled `full.jsonl`
 * chunks. Fail-soft throughout: a missing shard/transcript yields an empty
 * transcript plus warnings rather than throwing.
 */
export async function readSessionTranscript(
  repoRoot: string,
  checkpointId: string,
  index: number,
): Promise<Transcript> {
  const warnings: string[] = [];
  const shard = shardPath(checkpointId);
  const dir = `${shard}/${index}`;

  // Session metadata (also carries compact_transcript_start).
  const metaRes = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${dir}/metadata.json`,
  ]);
  const session: Session = metaRes.ok
    ? parseSessionMetadata(metaRes.stdout, checkpointId, index) ?? {
        checkpointId,
        index,
      }
    : { checkpointId, index };
  if (!metaRes.ok) {
    warnings.push(
      `checkpoint ${checkpointId} session ${index}: metadata not found`,
    );
  }

  // Prefer the compacted transcript, honoring the compact offset.
  const compactRes = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${dir}/transcript.jsonl`,
  ]);
  if (compactRes.ok) {
    const compactStart = metaRes.ok
      ? readCompactStart(metaRes.stdout)
      : undefined;
    const parsed = parseTranscript(compactRes.stdout, { compactStart });
    warnings.push(...parsed.warnings);
    return { session, items: parsed.items, warnings };
  }

  // Fall back to the raw full.jsonl chunks (reassembled).
  const chunks = await readFullChunks(repoRoot, shard, index);
  if (chunks.length > 0) {
    const reassembled = reassembleChunks(chunks);
    const parsed = parseTranscript(reassembled);
    warnings.push(...parsed.warnings);
    return { session, items: parsed.items, warnings };
  }

  warnings.push(
    `checkpoint ${checkpointId} session ${index}: no transcript found (transcript.jsonl / full.jsonl absent)`,
  );
  return { session, items: [], warnings };
}

/**
 * Read the `full.jsonl`, `full.jsonl.001`, … chunk files for a session shard.
 * Discovers chunk names from the tree so any number of chunks is supported.
 */
async function readFullChunks(
  repoRoot: string,
  shard: string,
  index: number,
): Promise<TranscriptChunk[]> {
  const dir = `${shard}/${index}`;
  const listing = await runGit(repoRoot, [
    "ls-tree",
    "--name-only",
    `${CHECKPOINTS_BRANCH}:${dir}`,
  ]);
  if (!listing.ok) return [];

  const chunkNames = listing.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((name) => /^full\.jsonl(\.\d+)?$/.test(name));

  const chunks: TranscriptChunk[] = [];
  for (const name of chunkNames) {
    const res = await runGit(repoRoot, ["show", `${CHECKPOINTS_BRANCH}:${dir}/${name}`]);
    if (res.ok) chunks.push({ name, content: res.stdout });
  }
  return chunks;
}
