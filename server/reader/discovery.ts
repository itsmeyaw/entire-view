/**
 * Lane discovery (Seam 1 internals).
 *
 * Builds the set of branch lanes for a repo by shelling out to `git` for READS
 * only (never writes to refs, `.git/entire-sessions`, or checkpoints). A lane
 * exists for every branch that is EITHER checked out in a git worktree OR
 * carries committed `entire` data (an `Entire-Checkpoint`/`Entire-Session`
 * trailer on a reachable commit). Branches with neither are omitted.
 *
 * Fail-soft everywhere: any git/parse problem is appended to `warnings`
 * (and mirrored onto the affected lane) rather than thrown, so a format drift
 * or a missing checkpoints branch degrades the view instead of breaking it.
 * See `entire-cli/docs/architecture/sessions-and-checkpoints.md`.
 *
 * #7 will layer live-session detection on top by promoting a lane's `status`
 * to `"live"`; the discovery here intentionally leaves that seam untouched
 * (every lane it produces is `"committed"` or `"idle"`).
 */

import type { Lane } from "@/shared/snapshot";
import {
  isCheckpointId,
  parseCheckpointSummary,
  shardPath,
  shortCheckpointId,
} from "./checkpoint";

/** The internal branch holding committed checkpoints — never a lane. */
const CHECKPOINTS_BRANCH = "entire/checkpoints/v1";
/** All `entire/*` refs are internal bookkeeping (checkpoints, shadow branches). */
const INTERNAL_BRANCH_PREFIX = "entire/";

/** Record separator / unit separator for machine-parsing `git log` output. */
const RS = "\x1e";
const US = "\x1f";

/** Trailer that links a user commit to a checkpoint id. */
const CHECKPOINT_TRAILER_RE = /^Entire-Checkpoint:\s*(\S+)\s*$/im;
/** Presence of any session trailer also marks a branch as having entire data. */
const SESSION_TRAILER_RE = /^Entire-Session:\s*\S+\s*$/im;

/** Result of a fail-soft git invocation. */
export interface GitResult {
  ok: boolean;
  stdout: string;
}

/** The lanes discovered for a repo, plus any snapshot-level warnings. */
export interface DiscoverLanesResult {
  lanes: Lane[];
  warnings: string[];
}

/**
 * Run a read-only git command in `repoRoot`. Never throws: a non-zero exit or
 * spawn failure resolves to `{ ok: false }` so callers can degrade soft.
 *
 * Exported so other Seam-1 modules (e.g. `branch-detail.ts`) share the same
 * fail-soft git shell-out rather than duplicating it.
 */
export async function runGit(
  repoRoot: string,
  args: string[],
): Promise<GitResult> {
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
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

/** Short local branch names, excluding `entire/*` internal refs. */
async function listBranches(repoRoot: string): Promise<string[]> {
  const res = await runGit(repoRoot, [
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads",
  ]);
  if (!res.ok) return [];
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((b) => b !== CHECKPOINTS_BRANCH && !b.startsWith(INTERNAL_BRANCH_PREFIX));
}

/** Map of branch name -> absolute worktree path for every checked-out branch. */
async function listWorktreeBranches(
  repoRoot: string,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const res = await runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return map;

  let currentPath: string | undefined;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("branch ") && currentPath) {
      const ref = line.slice("branch ".length).trim();
      const branch = ref.replace(/^refs\/heads\//, "");
      map.set(branch, currentPath);
    } else if (line.length === 0) {
      currentPath = undefined;
    }
  }
  return map;
}

/**
 * Resolve the repo's default branch (the base for commits-ahead): the target
 * of `origin/HEAD` if set, else `main`, else `master`, else undefined.
 *
 * Exported so `branch-detail.ts` resolves the base the same way lane discovery
 * does, keeping the two views consistent.
 */
export async function resolveDefaultBranch(
  repoRoot: string,
): Promise<string | undefined> {
  const originHead = await runGit(repoRoot, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ]);
  if (originHead.ok) {
    const ref = originHead.stdout.trim();
    const name = ref.replace(/^refs\/remotes\/origin\//, "");
    if (name.length > 0) return name;
  }
  for (const candidate of ["main", "master"]) {
    const exists = await runGit(repoRoot, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${candidate}`,
    ]);
    if (exists.ok) return candidate;
  }
  return undefined;
}

/** Entire-data facts derived from a branch's reachable commit trailers. */
interface BranchEntireData {
  hasEntireData: boolean;
  /** Checkpoint id from the most recent commit carrying an `Entire-Checkpoint`. */
  latestCheckpointId?: string;
}

/**
 * Inspect a branch's reachable commits (newest first) for `entire` trailers.
 * `hasEntireData` is true if any reachable commit carries a checkpoint or
 * session trailer; `latestCheckpointId` is the checkpoint id on the most
 * recent commit that carries one (and is a well-formed id).
 */
async function readBranchEntireData(
  repoRoot: string,
  branch: string,
): Promise<BranchEntireData> {
  const res = await runGit(repoRoot, [
    "log",
    `--format=%H${US}%B${RS}`,
    branch,
  ]);
  if (!res.ok) return { hasEntireData: false };

  let hasEntireData = false;
  let latestCheckpointId: string | undefined;

  for (const record of res.stdout.split(RS)) {
    const sep = record.indexOf(US);
    if (sep === -1) continue;
    const body = record.slice(sep + 1);

    const checkpointMatch = CHECKPOINT_TRAILER_RE.exec(body);
    const hasCheckpoint = checkpointMatch !== null;
    const hasSession = SESSION_TRAILER_RE.test(body);
    if (hasCheckpoint || hasSession) hasEntireData = true;

    if (
      latestCheckpointId === undefined &&
      hasCheckpoint &&
      isCheckpointId(checkpointMatch[1])
    ) {
      // Commits stream newest-first, so the first match is the latest.
      latestCheckpointId = checkpointMatch[1];
    }
  }

  return { hasEntireData, latestCheckpointId };
}

/** Count how many commits `branch` is ahead of `base`. Undefined if unknown. */
async function commitsAhead(
  repoRoot: string,
  base: string,
  branch: string,
): Promise<number | undefined> {
  const res = await runGit(repoRoot, [
    "rev-list",
    "--count",
    `${base}..${branch}`,
  ]);
  if (!res.ok) return undefined;
  const n = Number.parseInt(res.stdout.trim(), 10);
  return Number.isNaN(n) ? undefined : n;
}

/**
 * Build the {@link Lane.latestCheckpoint} for a branch from its latest
 * checkpoint id, reading the committed metadata on `entire/checkpoints/v1`.
 * Fail-soft: if the checkpoints branch/metadata is missing or unparseable, the
 * lane still gets a minimal `{ id, shortId }` checkpoint and a warning is
 * recorded via `warn`.
 */
async function buildLatestCheckpoint(
  repoRoot: string,
  branch: string,
  checkpointId: string,
  warn: (message: string) => void,
): Promise<Lane["latestCheckpoint"]> {
  const shard = shardPath(checkpointId);
  const dirMeta = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${shard}/metadata.json`,
  ]);

  if (!dirMeta.ok) {
    warn(
      `lane "${branch}": checkpoint ${checkpointId} metadata not found on ${CHECKPOINTS_BRANCH}`,
    );
    return { id: checkpointId, shortId: shortCheckpointId(checkpointId) };
  }

  const summary = parseCheckpointSummary(dirMeta.stdout, checkpointId);
  if (!summary) {
    warn(
      `lane "${branch}": checkpoint ${checkpointId} metadata is unparseable (unrecognized/newer format)`,
    );
    return { id: checkpointId, shortId: shortCheckpointId(checkpointId) };
  }

  // Best-effort: pull createdAt from the first session's metadata. Its absence
  // is not a degradation worth warning about (older checkpoints, imports).
  const sessionMeta = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:${shard}/0/metadata.json`,
  ]);
  if (sessionMeta.ok) {
    try {
      const parsed: unknown = JSON.parse(sessionMeta.stdout);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as { created_at?: unknown }).created_at === "string"
      ) {
        summary.createdAt = (parsed as { created_at: string }).created_at;
      }
    } catch {
      // ignore — createdAt stays undefined
    }
  }

  return summary;
}

/**
 * Discover all branch lanes for `repoRoot`. Read-only and fail-soft: the
 * returned `warnings` collect any soft-degradation encountered (and are also
 * mirrored onto the affected lane's own `warnings`).
 */
export async function discoverLanes(
  repoRoot: string,
): Promise<DiscoverLanesResult> {
  const warnings: string[] = [];
  const [branches, worktrees, defaultBranch] = await Promise.all([
    listBranches(repoRoot),
    listWorktreeBranches(repoRoot),
    resolveDefaultBranch(repoRoot),
  ]);

  // Candidate branches = local branches ∪ worktree branches. The per-branch
  // entire-data check below decides which candidates actually become lanes.
  // Internal `entire/*` refs are never lanes (filtered on both sources).
  const candidates = new Set<string>(branches);
  for (const branch of worktrees.keys()) {
    if (branch === CHECKPOINTS_BRANCH || branch.startsWith(INTERNAL_BRANCH_PREFIX)) {
      continue;
    }
    candidates.add(branch);
  }

  const lanes: Lane[] = [];
  for (const branch of candidates) {
    const worktreePath = worktrees.get(branch);
    const entire = await readBranchEntireData(repoRoot, branch);

    // Omit stale branches: no worktree AND no entire data.
    if (worktreePath === undefined && !entire.hasEntireData) continue;

    const lane: Lane = {
      branch,
      hasEntireData: entire.hasEntireData,
      status: entire.hasEntireData ? "committed" : "idle",
    };
    if (worktreePath !== undefined) lane.worktreePath = worktreePath;

    const laneWarnings: string[] = [];
    const warn = (message: string) => {
      laneWarnings.push(message);
      warnings.push(message);
    };

    if (entire.latestCheckpointId !== undefined) {
      lane.latestCheckpoint = await buildLatestCheckpoint(
        repoRoot,
        branch,
        entire.latestCheckpointId,
        warn,
      );
    }

    // commits-ahead-of-base, when a distinct base is resolvable.
    if (defaultBranch !== undefined && defaultBranch !== branch) {
      const ahead = await commitsAhead(repoRoot, defaultBranch, branch);
      if (ahead !== undefined) {
        lane.base = defaultBranch;
        lane.commitsAhead = ahead;
      }
    }

    if (laneWarnings.length > 0) lane.warnings = laneWarnings;
    lanes.push(lane);
  }

  return { lanes, warnings };
}
