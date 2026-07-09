/**
 * Git-as-context reader (Seam 1 internals) — #6.
 *
 * Surfaces git ONLY where it enriches the entire story: the LANDING COMMIT for
 * a checkpoint (the user commit whose `Entire-Checkpoint` trailer matches), its
 * `Entire-*` trailers, its base->HEAD relation, and its touched-file diffs.
 *
 * This is deliberately NOT a general commit-graph/DAG browser or an
 * arbitrary-diff explorer — it only ever reads a single, checkpoint-linked
 * landing commit and scopes the diff to that commit's touched files.
 *
 * Read-only and fail-soft: it shells out to `git` for READS only (via the
 * shared `runGit`) and NEVER throws for `entire`-format problems — an unknown
 * checkpoint yields `undefined`, a malformed attribution trailer leaves the
 * parsed fields undefined plus a warning. See
 * docs/adr/0001-read-entire-data-directly.md.
 */

import type {
  Attribution,
  DiffHunk,
  FileDiff,
  Lane,
  LandingCommit,
  LandingCommitTrailers,
} from "@/shared/snapshot";
import { resolveDefaultBranch, runGit } from "./discovery";

/** Record + unit separators for machine-parsing `git log` output. */
const RS = "\x1e";
const US = "\x1f";

/** Trailer matchers (multiline, case-insensitive, tolerant of leading space). */
const TRAILER_RES = {
  checkpoint: /^\s*Entire-Checkpoint:\s*(.+?)\s*$/im,
  session: /^\s*Entire-Session:\s*(.+?)\s*$/im,
  strategy: /^\s*Entire-Strategy:\s*(.+?)\s*$/im,
  agent: /^\s*Entire-Agent:\s*(.+?)\s*$/im,
  attribution: /^\s*Entire-Attribution:\s*(.+?)\s*$/im,
} as const;

/**
 * Parse an `Entire-Attribution` trailer value into an {@link Attribution}.
 *
 * Grammar (tolerant): `<pct>% agent (<agentLines>/<totalLines> lines)`, where
 * either the percentage OR the `(a/b lines)` group may be absent. Whitespace
 * around tokens is ignored. `humanLines` is derived as `total - agent` when
 * both are present. Anything unrecognized leaves the corresponding fields
 * undefined — this NEVER throws.
 */
export function parseAttribution(value: string): Attribution {
  const attribution: Attribution = {};

  const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(value);
  if (pctMatch) {
    const pct = Number.parseFloat(pctMatch[1]);
    if (Number.isFinite(pct)) attribution.agentPercentage = pct;
  }

  const linesMatch = /\(\s*(\d+)\s*\/\s*(\d+)\s*lines?\s*\)/i.exec(value);
  if (linesMatch) {
    const agent = Number.parseInt(linesMatch[1], 10);
    const total = Number.parseInt(linesMatch[2], 10);
    if (Number.isFinite(agent)) attribution.agentLines = agent;
    if (Number.isFinite(total)) attribution.totalLines = total;
    if (
      attribution.agentLines !== undefined &&
      attribution.totalLines !== undefined
    ) {
      attribution.humanLines = attribution.totalLines - attribution.agentLines;
    }
  }

  return attribution;
}

/** Match one trailer value out of a commit body, or undefined. */
function matchTrailer(body: string, re: RegExp): string | undefined {
  const m = re.exec(body);
  return m ? m[1].trim() : undefined;
}

/** Parse the `Entire-*` trailers out of a commit message body. */
function parseTrailers(body: string): LandingCommitTrailers {
  const trailers: LandingCommitTrailers = {};
  const checkpoint = matchTrailer(body, TRAILER_RES.checkpoint);
  if (checkpoint) trailers.checkpoint = checkpoint;
  const session = matchTrailer(body, TRAILER_RES.session);
  if (session) trailers.session = session;
  const strategy = matchTrailer(body, TRAILER_RES.strategy);
  if (strategy) trailers.strategy = strategy;
  const agent = matchTrailer(body, TRAILER_RES.agent);
  if (agent) trailers.agent = agent;
  const attribution = matchTrailer(body, TRAILER_RES.attribution);
  if (attribution) trailers.attribution = attribution;
  return trailers;
}

/** Extract the new-path filename from a `diff --git a/… b/…` header line. */
function parseDiffHeaderPath(line: string): { path: string; oldPath?: string } | undefined {
  // `diff --git a/<old> b/<new>` — paths may contain spaces; grab a/ and b/.
  const m = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
  if (!m) return undefined;
  const oldPath = m[1];
  const path = m[2];
  return oldPath === path ? { path } : { path, oldPath };
}

/**
 * Parse a unified diff (output of `git show --format=` / `git diff`) into
 * structured {@link FileDiff}s with classified added/removed/context lines.
 * Fail-soft: unrecognized lines are ignored; empty input yields `[]`.
 */
export function parseFileDiffs(raw: string): FileDiff[] {
  if (raw.trim().length === 0) return [];

  const files: FileDiff[] = [];
  let current: FileDiff | undefined;
  let currentHunk: DiffHunk | undefined;

  const lines = raw.split("\n");
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const parsed = parseDiffHeaderPath(line);
      current = {
        path: parsed?.path ?? "",
        status: "modified",
        hunks: [],
        addedLines: 0,
        removedLines: 0,
      };
      if (parsed?.oldPath) current.oldPath = parsed.oldPath;
      currentHunk = undefined;
      files.push(current);
      continue;
    }
    if (!current) continue;

    if (line.startsWith("new file mode")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ") || line.startsWith("rename to ")) {
      current.status = "renamed";
      continue;
    }
    if (line.startsWith("Binary files ")) {
      current.binary = true;
      continue;
    }
    // File header lines we do not need for classification.
    if (
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("old mode ") ||
      line.startsWith("new mode ") ||
      line.startsWith("similarity index ") ||
      line.startsWith("copy from ") ||
      line.startsWith("copy to ")
    ) {
      continue;
    }

    if (line.startsWith("@@")) {
      currentHunk = { header: line, lines: [] };
      current.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith("+")) {
      currentHunk.lines.push({ kind: "added", content: line.slice(1) });
      current.addedLines += 1;
    } else if (line.startsWith("-")) {
      currentHunk.lines.push({ kind: "removed", content: line.slice(1) });
      current.removedLines += 1;
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push({ kind: "context", content: line.slice(1) });
    }
    // "\ No newline at end of file" and blank separators are ignored.
  }

  return files as FileDiff[];
}

/** A landing commit's raw identity + body, resolved from a checkpoint id. */
interface RawLandingCommit {
  sha: string;
  shortSha: string;
  committedAt: string;
  author: string;
  subject: string;
  body: string;
}

/**
 * Find the user commit whose `Entire-Checkpoint` trailer matches `checkpointId`.
 * Scans all reachable commits (newest first) and returns the first match, or
 * undefined when none carries the trailer.
 */
async function findLandingCommit(
  repoRoot: string,
  checkpointId: string,
): Promise<RawLandingCommit | undefined> {
  const res = await runGit(repoRoot, [
    "log",
    "--all",
    `--format=%H${US}%h${US}%cI${US}%an${US}%s${US}%B${RS}`,
  ]);
  if (!res.ok) return undefined;

  const trailerRe = TRAILER_RES.checkpoint;
  for (const record of res.stdout.split(RS)) {
    const trimmed = record.replace(/^\n+/, "");
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(US);
    if (parts.length < 6) continue;
    const [sha, shortSha, committedAt, author, subject] = parts;
    const body = parts.slice(5).join(US);

    const m = trailerRe.exec(body);
    if (m && m[1].trim() === checkpointId) {
      return {
        sha: sha.trim(),
        shortSha: shortSha.trim(),
        committedAt: committedAt.trim(),
        author: author.trim(),
        subject,
        body,
      };
    }
  }
  return undefined;
}

/** Read the structured, single-commit diff (scoped to that commit's changes). */
async function readCommitDiff(
  repoRoot: string,
  sha: string,
): Promise<FileDiff[]> {
  // `git show --format=` prints only the diff for `sha` itself (its change
  // relative to its first parent), inherently scoping to the landing commit.
  const res = await runGit(repoRoot, [
    "show",
    "--format=",
    "--no-color",
    "--unified=3",
    sha,
  ]);
  if (!res.ok) return [];
  return parseFileDiffs(res.stdout);
}

/** Count commits `branch`-tip (containing `sha`) is ahead of `base`. */
async function commitsAheadOf(
  repoRoot: string,
  base: string,
  ref: string,
): Promise<number | undefined> {
  const res = await runGit(repoRoot, ["rev-list", "--count", `${base}..${ref}`]);
  if (!res.ok) return undefined;
  const n = Number.parseInt(res.stdout.trim(), 10);
  return Number.isNaN(n) ? undefined : n;
}

/** Find a branch (ref) that contains `sha`, preferring a non-default branch. */
async function branchContaining(
  repoRoot: string,
  sha: string,
  base: string | undefined,
): Promise<string | undefined> {
  const res = await runGit(repoRoot, [
    "branch",
    "--format=%(refname:short)",
    "--contains",
    sha,
  ]);
  if (!res.ok) return undefined;
  const branches = res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("entire/") && l !== "(HEAD detached)");
  if (branches.length === 0) return undefined;
  // Prefer a branch that is not the base, so base->HEAD is a meaningful ahead.
  const nonBase = branches.find((b) => b !== base);
  return nonBase ?? branches[0];
}

/**
 * Read the {@link LandingCommit} for a checkpoint: the user commit whose
 * `Entire-Checkpoint` trailer matches, with its `Entire-*` trailers, parsed
 * attribution, base->HEAD relation, and touched-file diffs.
 *
 * Returns `undefined` when no matching commit exists. Read-only and fail-soft
 * throughout — never throws for `entire`/git-format problems.
 */
export async function readLandingCommit(
  repoRoot: string,
  checkpointId: string,
): Promise<LandingCommit | undefined> {
  const raw = await findLandingCommit(repoRoot, checkpointId);
  if (!raw) return undefined;

  const warnings: string[] = [];
  const trailers = parseTrailers(raw.body);

  const files = await readCommitDiff(repoRoot, raw.sha);

  const landing: LandingCommit = {
    checkpointId,
    sha: raw.sha,
    shortSha: raw.shortSha,
    subject: raw.subject,
    message: raw.body,
    trailers,
    files,
  };
  if (raw.committedAt.length > 0) landing.committedAt = raw.committedAt;
  if (raw.author.length > 0) landing.author = raw.author;

  // Attribution: prefer the trailer; parse tolerantly.
  if (trailers.attribution !== undefined) {
    const parsed = parseAttribution(trailers.attribution);
    if (
      parsed.agentPercentage === undefined &&
      parsed.agentLines === undefined &&
      parsed.totalLines === undefined
    ) {
      warnings.push(
        `checkpoint ${checkpointId}: Entire-Attribution trailer "${trailers.attribution}" is unrecognized`,
      );
    } else {
      landing.attribution = parsed;
    }
  }

  // base->HEAD relation: resolve the default branch, find a branch containing
  // the landing commit, and count how far ahead of the base it is.
  const base = await resolveDefaultBranch(repoRoot);
  if (base !== undefined) {
    landing.base = base;
    const ref = await branchContaining(repoRoot, raw.sha, base);
    if (ref !== undefined && ref !== base) {
      const ahead = await commitsAheadOf(repoRoot, base, ref);
      if (ahead !== undefined) landing.commitsAhead = ahead;
    } else {
      const ahead = await commitsAheadOf(repoRoot, base, raw.sha);
      if (ahead !== undefined) landing.commitsAhead = ahead;
    }
  }

  if (warnings.length > 0) landing.warnings = warnings;
  return landing;
}

/**
 * Populate each lane's `attribution` from its latest checkpoint's landing
 * commit `Entire-Attribution` trailer (#6). Mutates lanes in place; lanes
 * without a `latestCheckpoint`, or whose checkpoint has no landing commit /
 * attribution, are left untouched. Fail-soft: returns any soft-degradation
 * warnings (mirrored onto `lane.warnings`) rather than throwing.
 */
export async function enrichLanesWithAttribution(
  repoRoot: string,
  lanes: Lane[],
): Promise<string[]> {
  const warnings: string[] = [];
  for (const lane of lanes) {
    const checkpointId = lane.latestCheckpoint?.id;
    if (checkpointId === undefined) continue;

    const landing = await readLandingCommit(repoRoot, checkpointId);
    if (!landing) continue;
    if (landing.attribution) lane.attribution = landing.attribution;
    if (landing.warnings && landing.warnings.length > 0) {
      lane.warnings = [...(lane.warnings ?? []), ...landing.warnings];
      warnings.push(...landing.warnings);
    }
  }
  return warnings;
}
