import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readDiagnostics } from "./diagnostics";

async function git(cwd: string, args: string[]) {
  const process = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (await process.exited) throw new Error(`git ${args.join(" ")} failed`);
}

describe("readDiagnostics", () => {
  test("reports repository context and localized malformed data warnings", async () => {
    const repo = await mkdtemp(join(tmpdir(), "entire-view-diagnostics-"));
    try {
      await git(repo, ["init", "-q", "-b", "main"]);
      await git(repo, ["config", "user.email", "test@example.com"]);
      await git(repo, ["config", "user.name", "Test"]);
      await git(repo, ["remote", "add", "origin", "https://github.com/acme/project.git"]);
      await git(repo, ["commit", "--allow-empty", "-qm", "initial"]);
      const diagnostics = await readDiagnostics(repo, ["checkpoint abc: metadata unparseable"]);
      expect(diagnostics).toEqual(expect.objectContaining({
        repoPath: repo, remote: "https://github.com/acme/project.git", branch: "main",
        refresh: expect.objectContaining({ state: "connected" }),
      }));
      expect(diagnostics.worktrees.some((worktree) => basename(worktree.path) === basename(repo))).toBe(true);
      expect(diagnostics.warnings).toEqual([expect.objectContaining({ entity: "checkpoint", identifiers: ["abc"] })]);
    } finally { await rm(repo, { recursive: true, force: true }); }
  });
});
