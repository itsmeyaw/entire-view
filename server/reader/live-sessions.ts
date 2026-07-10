/**
 * Live-session reader (Seam 1 internals, #7 live).
 *
 * Reads IN-FLIGHT session state from `<git-common-dir>/entire-sessions/*.json`.
 * These files live in the git COMMON dir (shared across all worktrees), so a
 * single entire-view instance sees every worktree's live sessions. This is
 * READ-ONLY (never writes to sessions, refs, or checkpoints) and FAIL-SOFT:
 * a missing dir yields no sessions and no warnings; a partial/mid-write or
 * unparseable file is skipped with a warning rather than throwing (so a file
 * caught mid-write by the watcher never corrupts the view).
 *
 * ENDED sessions are NOT in-flight: their state file lingers on disk after the
 * session finishes (`phase: "ended"`), and surfacing them would resurrect a
 * merged/deleted branch as a phantom "live" lane. They are skipped here.
 *
 * A session-state file is `<uuid>.json`; sibling files (`<uuid>.agent`,
 * `.model`, `.banner`, `.trail-scope.json`) are NOT session state and are
 * skipped — note `.trail-scope.json` also ends in `.json`, so we match on the
 * exact `<uuid>.json` shape rather than a bare `.json` suffix.
 *
 * See `entire-cli/docs/architecture/sessions-and-checkpoints.md` ("Session
 * State") and the real on-disk fields (`session_id`, `branch`, `phase`,
 * `turn_id`, `last_prompt`, `last_interaction_time`, `started_at`,
 * `agent_type`, `worktree_path`, `checkpoint_count`, `files_touched`,
 * `token_usage`).
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Lane, LiveSession, TokenUsage } from "@/shared/snapshot";
import { runGit } from "./discovery";

/** The directory (relative to the git common dir) holding live session state. */
const SESSIONS_DIRNAME = "entire-sessions";

/**
 * A `<uuid>.json` session-state filename: the id segment (no interior `.`)
 * followed by a single `.json` suffix. This deliberately excludes sibling
 * files like `<uuid>.trail-scope.json` (which also ends in `.json` but carries
 * an extra dotted segment) and `<uuid>.agent`/`.model`/`.banner`. Capture group
 * 1 is the id, used as the sessionId fallback when the JSON lacks `session_id`.
 */
const SESSION_FILE_RE = /^([^.]+)\.json$/;

/** The result of a live-session read: the sessions plus soft-degradation warnings. */
export interface ReadLiveSessionsResult {
  live: LiveSession[];
  warnings: string[];
}

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Coerce to a finite number, defaulting to 0 (matches sessions.ts). */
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

/** Set `session[key]` from `raw[field]` when it is a non-empty string. */
function optStr(raw: Record<string, unknown>, field: string): string | undefined {
  const v = raw[field];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * Parse a session-state `<uuid>.json` blob into a {@link LiveSession}. Fail-soft:
 * returns `undefined` only when the JSON itself is unparseable; a valid-but-
 * partial object still yields a session (id falling back to `fileId`).
 */
export function parseLiveSession(
  raw: string,
  fileId: string,
): LiveSession | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;

  const session: LiveSession = {
    sessionId: optStr(parsed, "session_id") ?? fileId,
  };

  const branch = optStr(parsed, "branch");
  if (branch !== undefined) session.branch = branch;
  const phase = optStr(parsed, "phase");
  if (phase !== undefined) session.phase = phase;
  const turnId = optStr(parsed, "turn_id");
  if (turnId !== undefined) session.turnId = turnId;
  const lastPrompt = optStr(parsed, "last_prompt");
  if (lastPrompt !== undefined) session.lastPrompt = lastPrompt;
  const lastInteraction = optStr(parsed, "last_interaction_time");
  if (lastInteraction !== undefined) session.lastInteractionTime = lastInteraction;
  const startedAt = optStr(parsed, "started_at");
  if (startedAt !== undefined) session.startedAt = startedAt;
  const agentType = optStr(parsed, "agent_type");
  if (agentType !== undefined) session.agentType = agentType;
  const worktreePath = optStr(parsed, "worktree_path");
  if (worktreePath !== undefined) session.worktreePath = worktreePath;

  if (
    typeof parsed.checkpoint_count === "number" &&
    Number.isFinite(parsed.checkpoint_count)
  ) {
    session.checkpointCount = parsed.checkpoint_count;
  }
  if (Array.isArray(parsed.files_touched)) {
    session.filesTouched = parsed.files_touched.filter(
      (f): f is string => typeof f === "string",
    );
  }
  const tokenUsage = parseTokenUsage(parsed.token_usage);
  if (tokenUsage) session.tokenUsage = tokenUsage;

  return session;
}

/**
 * Resolve the absolute path to `<git-common-dir>/entire-sessions` for `repoDir`.
 * Uses `git rev-parse --git-common-dir` so ALL worktrees resolve to the ONE
 * shared sessions directory. Returns `undefined` when the common dir can't be
 * resolved (e.g. not a git repo) — the caller then reports no live sessions.
 */
export async function resolveSessionsDir(
  repoDir: string,
): Promise<string | undefined> {
  const res = await runGit(repoDir, ["rev-parse", "--git-common-dir"]);
  if (!res.ok) return undefined;
  const commonDir = res.stdout.trim();
  if (commonDir.length === 0) return undefined;
  // `--git-common-dir` may be relative to `repoDir`; join keeps an absolute
  // path absolute and resolves a relative one against repoDir.
  const abs = commonDir.startsWith("/") ? commonDir : join(repoDir, commonDir);
  return join(abs, SESSIONS_DIRNAME);
}

/**
 * Read all in-flight live sessions for the repo containing `repoDir`.
 *
 * Read-only + fail-soft. A missing sessions dir is normal (no live work) and
 * yields `{ live: [], warnings: [] }`. Individual partial/unparseable files are
 * skipped with a warning so a file caught mid-write never breaks the view.
 */
export async function readLiveSessions(
  repoDir: string,
): Promise<ReadLiveSessionsResult> {
  const warnings: string[] = [];
  const dir = await resolveSessionsDir(repoDir);
  if (dir === undefined) return { live: [], warnings };

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    // Dir absent (no live sessions yet) — not a degradation worth warning about.
    return { live: [], warnings };
  }

  const live: LiveSession[] = [];
  for (const name of entries) {
    const match = SESSION_FILE_RE.exec(name);
    if (!match) continue;
    const fileId = match[1];

    let raw: string;
    try {
      raw = await readFile(join(dir, name), "utf8");
    } catch {
      // A file that vanished between readdir and read (e.g. session ended
      // mid-scan) is not fatal — skip it silently.
      continue;
    }

    const session = parseLiveSession(raw, fileId);
    if (session) {
      // An ended session's state file lingers on disk after it finishes; it is
      // no longer in-flight, so skip it. Otherwise `enrichLanesWithLiveSessions`
      // would resurrect a merged/deleted branch as a phantom "live" lane, or
      // inflate a live branch's session count with finished work.
      if (session.phase === "ended") continue;
      live.push(session);
    } else {
      // Partial/mid-write or unrecognized JSON — tolerate + surface, never throw.
      warnings.push(
        `live session ${name}: state file is partial or unparseable (skipped)`,
      );
    }
  }

  // Deterministic order: most recently interacted first, then by id.
  live.sort((a, b) => {
    const ta = a.lastInteractionTime ? Date.parse(a.lastInteractionTime) : 0;
    const tb = b.lastInteractionTime ? Date.parse(b.lastInteractionTime) : 0;
    if (ta !== tb) return tb - ta;
    return a.sessionId.localeCompare(b.sessionId);
  });

  return { live, warnings };
}

/**
 * Enrich lanes with live-session state (#7 live): for each live session, find
 * the lane matching its `branch`, set that lane's `status` to `"live"`, and
 * attach the session to `lane.liveSessions`. When no existing lane matches the
 * branch (a fresh branch whose only signal is an in-flight session), a
 * synthetic live lane is appended so the fleet stays complete.
 *
 * Mutates `lanes` in place and returns any soft-degradation warnings (e.g. a
 * live session with no `branch` to attach to). Pure aside from that mutation —
 * no I/O — so it is trivial to unit-test. The caller re-sorts via `sortLanes`
 * (which already lifts `"live"` lanes to the top).
 */
export function enrichLanesWithLiveSessions(
  lanes: Lane[],
  live: LiveSession[],
): string[] {
  const warnings: string[] = [];
  const byBranch = new Map<string, Lane>();
  for (const lane of lanes) byBranch.set(lane.branch, lane);

  for (const session of live) {
    const branch = session.branch;
    if (branch === undefined) {
      warnings.push(
        `live session ${session.sessionId}: no branch recorded; cannot attach to a lane`,
      );
      continue;
    }

    let lane = byBranch.get(branch);
    if (lane === undefined) {
      // A live session on a branch with no committed data and no worktree lane
      // yet — surface it as a synthetic live lane so the fleet is complete.
      lane = { branch, hasEntireData: false, status: "live" };
      lanes.push(lane);
      byBranch.set(branch, lane);
    }

    lane.status = "live";
    lane.liveSessions = [...(lane.liveSessions ?? []), session];
    if (session.worktreePath && lane.worktreePath === undefined) {
      lane.worktreePath = session.worktreePath;
    }
  }

  return warnings;
}
