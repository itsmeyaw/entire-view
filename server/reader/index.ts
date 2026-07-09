/**
 * Reader / adapter — SEAM 1.
 *
 * Takes a repository directory and produces a structured `DomainSnapshot`.
 * It is a fail-soft, versioned adapter over `entire`'s on-disk format
 * (docs/adr/0001-read-entire-data-directly.md): it shells out to `git` only
 * and NEVER depends on the `entire` binary. It is read-only — it must never
 * write to refs, `.git/entire-sessions`, or checkpoints.
 *
 * For this slice it only detects that the directory is a git repo and returns
 * an empty-but-valid snapshot. Deeper parsing (lanes, sessions, checkpoints,
 * transcripts, trails) arrives in #3+, appended via the extension points
 * documented on `DomainSnapshot`.
 *
 * FAIL-SOFT CONTRACT: the ONLY condition under which `readSnapshot` rejects is
 * "this is not a git repository" — a precondition the entry point/API surface
 * to the user as a clear error. Everything else (missing/unfamiliar `entire`
 * data, partial writes) must degrade into `warnings`, never throw.
 */

import { emptySnapshot, type DomainSnapshot } from "@/shared/snapshot";
import { discoverLanes } from "./discovery";
import { enrichLanesWithAttribution } from "./git-context";
import { sortLanes } from "./lanes";
import { enrichLanesWithSessions } from "./sessions";
import {
  enrichLanesWithLiveSessions,
  readLiveSessions,
} from "./live-sessions";

/** Thrown by `readSnapshot` when `repoDir` is not inside a git repository. */
export class NotAGitRepoError extends Error {
  readonly repoDir: string;

  constructor(repoDir: string) {
    super(`not a git repository: ${repoDir}`);
    this.name = "NotAGitRepoError";
    this.repoDir = repoDir;
  }
}

/**
 * Resolve the absolute git repository root that contains `repoDir`, or
 * `undefined` if `repoDir` is not inside a git repository.
 *
 * Uses `git rev-parse --show-toplevel`, which returns a non-zero exit code
 * (and prints a "not a git repository" message to stderr) outside a repo.
 */
export async function resolveRepoRoot(
  repoDir: string,
): Promise<string | undefined> {
  const proc = Bun.spawn(["git", "rev-parse", "--show-toplevel"], {
    cwd: repoDir,
    stdout: "pipe",
    stderr: "pipe",
  });

  const exitCode = await proc.exited;
  if (exitCode !== 0) return undefined;

  const stdout = await new Response(proc.stdout).text();
  const root = stdout.trim();
  return root.length > 0 ? root : undefined;
}

/**
 * Read a `DomainSnapshot` from a repository directory.
 *
 * @param repoDir absolute or relative path to a directory inside a git repo.
 * @throws {NotAGitRepoError} if `repoDir` is not inside a git repository.
 */
export async function readSnapshot(repoDir: string): Promise<DomainSnapshot> {
  const repoRoot = await resolveRepoRoot(repoDir);
  if (repoRoot === undefined) {
    throw new NotAGitRepoError(repoDir);
  }

  const snapshot = emptySnapshot(repoRoot);

  // #3: populate lanes from worktree branches ∪ branches with committed
  // `entire` data. Discovery is fail-soft — any git/parse problem it hits is
  // returned as a warning (and mirrored onto the affected lane) rather than
  // thrown, honoring the fail-soft contract above. Sorting is a pure,
  // #7-ready function (live-first, then recent activity). #5+ will attach
  // sessions/transcripts to the discovered lanes here.
  try {
    const { lanes, warnings } = await discoverLanes(repoRoot);
    snapshot.warnings.push(...warnings);

    // #5: attach session summaries to each lane that has a latest checkpoint,
    // so the frontend can expand a lane into its (concurrent) sessions without
    // a second round-trip. Fail-soft — any unreadable session degrades into a
    // warning (mirrored onto the lane) rather than throwing.
    const sessionWarnings = await enrichLanesWithSessions(repoRoot, lanes);
    snapshot.warnings.push(...sessionWarnings);

    // #6: attach the per-lane attribution indicator (agent vs human share) for
    // the lane's LATEST work, parsed from its latest checkpoint's landing-commit
    // `Entire-Attribution` trailer. Fail-soft — any unreadable landing commit
    // degrades into a warning (mirrored onto the lane) rather than throwing.
    const attributionWarnings = await enrichLanesWithAttribution(repoRoot, lanes);
    snapshot.warnings.push(...attributionWarnings);

    // #7 live: read in-flight sessions from `<git-common-dir>/entire-sessions/`
    // (shared across all worktrees) and promote each matching lane's `status`
    // to "live" + attach live-progress info. Kept SEPARATE from the #5 committed
    // enrichment above and fail-soft (partial/mid-write files are skipped with a
    // warning). Re-sorting via sortLanes then lifts the live lanes to the top.
    const { live, warnings: liveWarnings } = await readLiveSessions(repoRoot);
    snapshot.warnings.push(...liveWarnings);
    const enrichWarnings = enrichLanesWithLiveSessions(lanes, live);
    snapshot.warnings.push(...enrichWarnings);

    snapshot.lanes = sortLanes(lanes);
  } catch (err) {
    // Defensive: discovery should never throw, but if some unforeseen git
    // failure escapes, degrade to an empty-but-valid snapshot with a warning
    // rather than failing the whole request.
    const message = err instanceof Error ? err.message : String(err);
    snapshot.warnings.push(`lane discovery failed: ${message}`);
  }

  return snapshot;
}
