import { basename } from "node:path";
import type { BranchContext, LogicalSession, Project, Session } from "@entire-view/lib";
import { isCheckpointId } from "./checkpoint";
import { readSessions } from "./sessions";
import { readLiveSessions } from "./live-sessions";

const RS = "\x1e";
const CHECKPOINT_TRAILER_RE = /^Entire-Checkpoint:\s*(\S+)\s*$/im;
const FIELD_SEPARATOR = "\x1f";
const CHECKPOINT_READ_CONCURRENCY = 4;

async function git(repoRoot: string, args: string[]): Promise<string | undefined> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? stdout.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function isAncestor(repoRoot: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(["git", "merge-base", "--is-ancestor", ancestor, descendant], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    return (await proc.exited) === 0;
  } catch {
    return false;
  }
}

function remoteIdentity(remote: string | undefined): Project["remote"] {
  if (!remote) return undefined;
  const match = remote.match(/(?:github\.com[:/])([^/]+)\/([^/#]+?)(?:\.git)?$/i);
  return match ? { owner: match[1], name: match[2] } : undefined;
}

/** Reads only the configured origin when available; no remote is a valid Project. */
export async function readProject(repoRoot: string): Promise<Project> {
  const remote = remoteIdentity(await git(repoRoot, ["remote", "get-url", "origin"]));
  return { name: remote?.name ?? basename(repoRoot), repoRoot, ...(remote ? { remote } : {}) };
}

/**
 * Groups committed Session Segments by exact non-empty ID. Anonymous segments
 * deliberately use their checkpoint-local address and never join another row.
 */
export function groupSessionSegments(
  segments: Session[],
  contexts = new Map<string, BranchContext[]>(),
): LogicalSession[] {
  const grouped = new Map<string, Session[]>();
  const seen = new Set<string>();
  for (const segment of segments) {
    const address = `${segment.checkpointId}:${segment.index}`;
    if (seen.has(address)) continue;
    seen.add(address);
    const id = segment.sessionId !== undefined && segment.sessionId !== "" ? `session:${segment.sessionId}` : `anonymous:${address}`;
    grouped.set(id, [...(grouped.get(id) ?? []), segment]);
  }
  return [...grouped.entries()].map(([id, unsortedItems]) => {
    const items = [...unsortedItems].sort((a, b) =>
      a.checkpointId.localeCompare(b.checkpointId) || a.index - b.index,
    );
    const first = items[0];
    const sessionId = first.sessionId !== undefined && first.sessionId !== "" ? first.sessionId : undefined;
    const degraded = !sessionId;
    const prompt = items.map((item) => item.prompt?.trim()).find(Boolean);
    const intent = items.map((item) => item.intent?.trim()).find(Boolean);
    return {
      id,
      ...(sessionId ? { sessionId } : {}),
      title: prompt ?? intent ?? (degraded ? `Unidentified session ${first.checkpointId}:${first.index}` : `Session ${sessionId.slice(0, 12)}`),
      agent: items.find((item) => item.agent)?.agent,
      model: items.find((item) => item.model)?.model,
      branchContexts: deduplicateContexts(items.flatMap((item) => contexts.get(item.checkpointId) ?? [])),
      checkpointCount: new Set(items.map((item) => item.checkpointId)).size,
      status: "committed" as const,
      degraded,
      segments: items,
    };
  }).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

function deduplicateContexts(contexts: BranchContext[]): BranchContext[] {
  const unique = new Map<string, BranchContext>();
  for (const context of contexts) {
    const key = `${context.ref ?? ""}\0${context.worktreePath ?? ""}`;
    unique.set(key, context);
  }
  return [...unique.values()].sort((a, b) =>
    (a.ref ?? "").localeCompare(b.ref ?? "") || (a.worktreePath ?? "").localeCompare(b.worktreePath ?? ""),
  );
}

interface Worktree {
  path: string;
  head: string;
  ref?: string;
}

function parseWorktrees(output: string): Worktree[] {
  const worktrees: Worktree[] = [];
  for (const block of output.trim().split("\n\n")) {
    const fields = new Map(block.split("\n").map((line) => {
      const [key, ...value] = line.split(" ");
      return [key, value.join(" ")];
    }));
    const path = fields.get("worktree");
    const head = fields.get("HEAD");
    if (!path || !head) continue;
    const branch = fields.get("branch");
    worktrees.push({ path, head, ...(branch?.startsWith("refs/") ? { ref: branch.replace(/^refs\/(heads|remotes)\//, "") } : {}) });
  }
  return worktrees;
}

function isInternalRef(ref: string): boolean {
  return ref === "entire" || ref.startsWith("entire/") || /\/entire(?:\/|$)/.test(ref);
}

function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, "");
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  map: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await map(values[index]);
    }
  }));
  return results;
}

export interface LogicalSessionsQuery {
  limit?: number;
  /** Last returned logical-session identity; the following page begins after it. */
  cursor?: string;
  /** Case-insensitive server-side match across the session read model. */
  search?: string;
  /** Branch Context filters. Values within a filter are alternatives. */
  branches?: string[];
  agents?: string[];
  models?: string[];
}

function normalized(values: (string | undefined)[]): string[] {
  return values.flatMap((value) => {
    const normalizedValue = value?.trim().toLocaleLowerCase();
    return normalizedValue ? [normalizedValue] : [];
  });
}

function includesAllFilters(values: (string | undefined)[], filters: string[] | undefined): boolean {
  const requested = normalized(filters ?? []);
  return requested.length === 0 || requested.some((filter) => normalized(values).includes(filter));
}

function matchesLogicalSession(session: LogicalSession, query: LogicalSessionsQuery): boolean {
  if (!includesAllFilters(
    [session.agent, ...session.segments.map((segment) => segment.agent)],
    query.agents,
  )) return false;
  if (!includesAllFilters(
    [session.model, ...session.segments.map((segment) => segment.model)],
    query.models,
  )) return false;
  if (!includesAllFilters(
    session.branchContexts.flatMap((context) => [context.ref, context.worktreePath]),
    query.branches,
  )) return false;

  const search = query.search?.trim().toLocaleLowerCase();
  if (!search) return true;
  return normalized([
    session.id,
    session.sessionId,
    session.title,
    session.agent,
    session.model,
    ...session.branchContexts.flatMap((context) => [context.ref, context.worktreePath]),
    ...session.segments.flatMap((segment) => [
      segment.checkpointId,
      segment.sessionId,
      segment.prompt,
      segment.intent,
      segment.agent,
      segment.model,
    ]),
  ]).some((value) => value.includes(search));
}

function filterLogicalSessions(logical: LogicalSession[], query: number | LogicalSessionsQuery): LogicalSession[] {
  return typeof query === "number" ? logical : logical.filter((session) => matchesLogicalSession(session, query));
}

function pageLogicalSessions(logical: LogicalSession[], warnings: string[], limit: number, cursor: string | undefined) {
  const cursorIndex = cursor === undefined ? undefined : logical.findIndex((session) => session.id === cursor);
  if (cursorIndex === -1) return { sessions: [], warnings: [...warnings, "session cursor is no longer available"] };
  const start = cursorIndex === undefined ? 0 : cursorIndex + 1;
  const sessions = logical.slice(start, start + Math.max(1, limit));
  const nextCursor = start + sessions.length < logical.length ? sessions.at(-1)?.id : undefined;
  return { sessions, warnings, ...(nextCursor ? { nextCursor } : {}) };
}

function mergeLiveSessions(logical: LogicalSession[], live: Awaited<ReturnType<typeof readLiveSessions>>["live"]): LogicalSession[] {
  const committedBySessionId = new Map(logical.flatMap((item) => item.sessionId ? [[item.sessionId, item] as const] : []));
  for (const liveSession of live) {
    const branchContexts = deduplicateContexts([
      ...(liveSession.branch ? [{ ref: liveSession.branch, ...(liveSession.worktreePath ? { worktreePath: liveSession.worktreePath } : {}) }] : liveSession.worktreePath ? [{ worktreePath: liveSession.worktreePath }] : []),
    ]);
    const committed = committedBySessionId.get(liveSession.sessionId);
    if (committed) {
      committed.status = "live";
      committed.title = liveSession.lastPrompt?.trim() || committed.title;
      committed.agent ??= liveSession.agentType;
      committed.branchContexts = deduplicateContexts([...committed.branchContexts, ...branchContexts]);
      continue;
    }
    logical.push({ id: `session:${liveSession.sessionId}`, sessionId: liveSession.sessionId, title: liveSession.lastPrompt?.trim() || `Live session ${liveSession.sessionId.slice(0, 12)}`, agent: liveSession.agentType, branchContexts, checkpointCount: liveSession.checkpointCount ?? 0, status: "live", degraded: true, segments: [] });
  }
  return logical.sort((a, b) => Number(b.status === "live") - Number(a.status === "live") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** Bounded, fail-soft global committed-session projection across all refs. */
export async function readLogicalSessions(
  repoRoot: string,
  query: number | LogicalSessionsQuery = 100,
): Promise<{ sessions: LogicalSession[]; warnings: string[]; nextCursor?: string }> {
  const { limit = 100, cursor } = typeof query === "number" ? { limit: query } : query;
  const warnings: string[] = [];
  const liveResult = await readLiveSessions(repoRoot);
  warnings.push(...liveResult.warnings);
  const refs = await git(repoRoot, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"]);
  if (refs === undefined) return pageLogicalSessions(filterLogicalSessions(mergeLiveSessions([], liveResult.live), query), [...warnings, "unable to read repository history"], limit, cursor);
  const allRefs = refs.split("\n").filter(Boolean);
  const productRefs = allRefs.filter((ref) =>
    (ref.startsWith("refs/heads/") || ref.startsWith("refs/remotes/")) && !isInternalRef(shortRef(ref)),
  );
  const tagRefs = allRefs.filter((ref) => ref.startsWith("refs/tags/"));
  const commitBearingTags = (await Promise.all(tagRefs.map(async (ref) =>
    (await git(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) === undefined ? undefined : ref,
  ))).filter((ref): ref is string => ref !== undefined);
  const worktreeOutput = await git(repoRoot, ["worktree", "list", "--porcelain"]);
  const worktrees = worktreeOutput === undefined ? [] : parseWorktrees(worktreeOutput);
  const targets = [...new Set([...productRefs, ...commitBearingTags, ...worktrees.map((worktree) => worktree.head)])];
  if (targets.length === 0) return pageLogicalSessions(filterLogicalSessions(mergeLiveSessions([], liveResult.live), query), warnings, limit, cursor);
  const checkpointIds: string[] = [];
  const seen = new Set<string>();
  const checkpointCommits = new Map<string, Set<string>>();
  const log = await git(repoRoot, ["log", `--format=%H${FIELD_SEPARATOR}%B${RS}`, ...targets]);
  if (log === undefined) return pageLogicalSessions(filterLogicalSessions(mergeLiveSessions([], liveResult.live), query), [...warnings, "unable to read repository history"], limit, cursor);
  for (const record of log.split(RS)) {
    const [rawCommit, body] = record.split(FIELD_SEPARATOR, 2);
    const commit = rawCommit?.trim();
    if (!commit || body === undefined) continue;
      const id = CHECKPOINT_TRAILER_RE.exec(body)?.[1];
      if (id && isCheckpointId(id)) {
        if (!seen.has(id)) { seen.add(id); checkpointIds.push(id); }
        (checkpointCommits.get(id) ?? checkpointCommits.set(id, new Set()).get(id)!).add(commit);
      }
  }
  const contexts = new Map<string, BranchContext[]>();
  for (const [checkpointId, commits] of checkpointCommits) {
    const checkpointContexts: BranchContext[] = [];
    for (const commit of commits) {
      const containing = await git(repoRoot, ["for-each-ref", "--contains", commit, "--format=%(refname)", "refs/heads", "refs/remotes"]);
      for (const fullRef of (containing ?? "").split("\n").filter((ref) => ref && !isInternalRef(shortRef(ref)))) {
        const ref = shortRef(fullRef);
        const paths = worktrees.filter((worktree) => worktree.ref === ref).map((worktree) => worktree.path);
        checkpointContexts.push(...(paths.length ? paths.map((worktreePath) => ({ ref, worktreePath })) : [{ ref }]));
      }
      for (const worktree of worktrees.filter((worktree) => !worktree.ref)) {
        if (await isAncestor(repoRoot, commit, worktree.head)) checkpointContexts.push({ worktreePath: worktree.path });
      }
    }
    contexts.set(checkpointId, deduplicateContexts(checkpointContexts));
  }
  const segments: Session[] = [];
  const results = await mapWithConcurrency(checkpointIds, CHECKPOINT_READ_CONCURRENCY, (checkpointId) => readSessions(repoRoot, checkpointId));
  for (const result of results) {
    segments.push(...result.sessions);
    warnings.push(...result.warnings);
  }
  const logical = groupSessionSegments(segments, contexts);
  return pageLogicalSessions(filterLogicalSessions(mergeLiveSessions(logical, liveResult.live), query), warnings, limit, cursor);
}
