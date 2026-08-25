import { basename } from "node:path";
import type { LogicalSession, Project, Session } from "@entire-view/lib";
import { isCheckpointId } from "./checkpoint";
import { readSessions } from "./sessions";

const RS = "\x1e";
const CHECKPOINT_TRAILER_RE = /^Entire-Checkpoint:\s*(\S+)\s*$/im;

async function git(repoRoot: string, args: string[]): Promise<string | undefined> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? stdout.trim() : undefined;
  } catch {
    return undefined;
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
export function groupSessionSegments(segments: Session[]): LogicalSession[] {
  const grouped = new Map<string, Session[]>();
  const seen = new Set<string>();
  for (const segment of segments) {
    const address = `${segment.checkpointId}:${segment.index}`;
    if (seen.has(address)) continue;
    seen.add(address);
    const id = segment.sessionId?.trim() || address;
    grouped.set(id, [...(grouped.get(id) ?? []), segment]);
  }
  return [...grouped.entries()].map(([id, items]) => {
    const first = items[0];
    const degraded = !first.sessionId?.trim();
    return {
      id,
      title: degraded ? `Unidentified session ${id}` : `Session ${id.slice(0, 12)}`,
      agent: items.find((item) => item.agent)?.agent,
      model: items.find((item) => item.model)?.model,
      branchContexts: [],
      checkpointCount: new Set(items.map((item) => item.checkpointId)).size,
      status: "committed",
      degraded,
      segments: items,
    };
  });
}

/** Bounded, fail-soft global committed-session projection across all refs. */
export async function readLogicalSessions(
  repoRoot: string,
  limit = 100,
): Promise<{ sessions: LogicalSession[]; warnings: string[] }> {
  const warnings: string[] = [];
  const log = await git(repoRoot, ["log", "--all", `--format=%B${RS}`]);
  if (log === undefined) return { sessions: [], warnings: ["unable to read repository history"] };
  const checkpointIds: string[] = [];
  const seen = new Set<string>();
  for (const body of log.split(RS)) {
    const id = CHECKPOINT_TRAILER_RE.exec(body)?.[1];
    if (id && isCheckpointId(id) && !seen.has(id)) {
      seen.add(id);
      checkpointIds.push(id);
    }
  }
  const segments: Session[] = [];
  for (const checkpointId of checkpointIds) {
    const result = await readSessions(repoRoot, checkpointId);
    segments.push(...result.sessions);
    warnings.push(...result.warnings);
  }
  return { sessions: groupSessionSegments(segments).slice(0, Math.max(1, limit)), warnings };
}
