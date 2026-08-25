import type { ProjectDiagnostics } from "@entire-view/lib";
import { runGit } from "./discovery";

function warning(message: string): ProjectDiagnostics["warnings"][number] {
  const match = message.match(/^(checkpoint|session|lane)\s+[^a-zA-Z0-9]*([\w-]+)/i);
  return match
    ? { entity: match[1].toLowerCase(), identifiers: [match[2]], message }
    : { entity: "project", identifiers: [], message };
}

function worktrees(output: string): ProjectDiagnostics["worktrees"] {
  return output.trim().split("\n\n").flatMap((block) => {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) return [];
    const ref = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
    return [{ path, ...(ref ? { branch: ref } : {}) }];
  });
}

/** Read fail-soft, technical repository context. It never promotes data warnings into a blocking error. */
export async function readDiagnostics(repoRoot: string, warnings: string[] = []): Promise<ProjectDiagnostics> {
  const [remote, branch, worktreeResult, checkpointFormat] = await Promise.all([
    runGit(repoRoot, ["remote", "get-url", "origin"]),
    runGit(repoRoot, ["branch", "--show-current"]),
    runGit(repoRoot, ["worktree", "list", "--porcelain"]),
    runGit(repoRoot, ["show-ref", "--verify", "--quiet", "refs/heads/entire/checkpoints/v1"]),
  ]);
  return {
    repoPath: repoRoot,
    ...(remote.ok && remote.stdout.trim() ? { remote: remote.stdout.trim() } : {}),
    ...(branch.ok && branch.stdout.trim() ? { branch: branch.stdout.trim() } : {}),
    worktrees: worktreeResult.ok ? worktrees(worktreeResult.stdout) : [{ path: repoRoot }],
    formatVersions: checkpointFormat.ok ? ["entire/checkpoints/v1"] : [],
    refresh: { state: "connected", lastRefreshedAt: new Date().toISOString() },
    warnings: warnings.map(warning),
  };
}
