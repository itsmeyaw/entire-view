import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSnapshot } from "./index";
import { SNAPSHOT_SCHEMA_VERSION } from "@/shared/snapshot";

async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function initGitRepo(dir: string): Promise<void> {
  const proc = Bun.spawn(["git", "init", "-q"], { cwd: dir });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git init failed with code ${code}`);
}

describe("readSnapshot", () => {
  describe("on an empty git repo", () => {
    let repoDir: string;

    beforeAll(async () => {
      repoDir = await makeTempDir("entire-view-reader-git-");
      await initGitRepo(repoDir);
    });

    afterAll(async () => {
      await rm(repoDir, { recursive: true, force: true });
    });

    test("surfaces the checked-out default branch as an idle, entire-data-free lane", async () => {
      // #3: a branch checked out in ANY worktree (including the primary one) is
      // a lane, even with no `entire` data yet. A bare `git init` has its
      // default branch checked out, so exactly one idle lane is expected.
      const snapshot = await readSnapshot(repoDir);

      expect(snapshot.lanes.length).toBe(1);
      const lane = snapshot.lanes[0];
      expect(lane.hasEntireData).toBe(false);
      expect(lane.status).toBe("idle");
      expect(lane.worktreePath).toBeDefined();
      expect(lane.latestCheckpoint).toBeUndefined();
    });

    test("returns the current schema version", async () => {
      const snapshot = await readSnapshot(repoDir);

      expect(snapshot.schemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    });

    test("returns an ISO 8601 generatedAt timestamp", async () => {
      const snapshot = await readSnapshot(repoDir);

      expect(snapshot.generatedAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
      );
      expect(Number.isNaN(Date.parse(snapshot.generatedAt))).toBe(false);
    });

    test("resolves the repo root to the repo directory", async () => {
      const snapshot = await readSnapshot(repoDir);

      // git may canonicalize symlinks (e.g. /var -> /private/var on macOS),
      // so compare basenames rather than the full path.
      expect(snapshot.repoRoot.length).toBeGreaterThan(0);
      expect(snapshot.repoRoot.split("/").pop()).toBe(repoDir.split("/").pop());
    });

    test("returns an empty warnings array (no soft-degradation)", async () => {
      const snapshot = await readSnapshot(repoDir);

      expect(snapshot.warnings).toEqual([]);
    });
  });

  describe("on a repo with a worktree branch and committed entire data", () => {
    let repoDir: string;

    async function git(cwd: string, args: string[], input?: string) {
      const proc = Bun.spawn(["git", ...args], {
        cwd,
        stdin: input === undefined ? undefined : "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      if (input !== undefined && proc.stdin) {
        proc.stdin.write(input);
        await proc.stdin.end();
      }
      const [out, code] = await Promise.all([
        new Response(proc.stdout).text(),
        proc.exited,
      ]);
      if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code})`);
      return out;
    }

    beforeAll(async () => {
      repoDir = await makeTempDir("entire-view-reader-lanes-");
      await git(repoDir, ["init", "-q", "-b", "main"]);
      await git(repoDir, ["config", "user.email", "t@example.com"]);
      await git(repoDir, ["config", "user.name", "Test"]);
      await git(repoDir, ["config", "commit.gpgsign", "false"]);
      await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "init"]);
      // A branch carrying an Entire-Checkpoint trailer (has entire data).
      await git(repoDir, ["checkout", "-q", "-b", "feature/x"]);
      await git(repoDir, [
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        "work",
        "-m",
        "Entire-Checkpoint: 4c79817c4e8d",
      ]);
      await git(repoDir, ["checkout", "-q", "main"]);
    });

    afterAll(async () => {
      await rm(repoDir, { recursive: true, force: true });
    });

    test("returns a lane for the branch with entire data", async () => {
      const snapshot = await readSnapshot(repoDir);
      const lane = snapshot.lanes.find((l) => l.branch === "feature/x");
      expect(lane).toBeDefined();
      expect(lane?.hasEntireData).toBe(true);
      expect(lane?.latestCheckpoint?.id).toBe("4c79817c4e8d");
    });

    test("sorts lanes live-first then by recent activity (via sortLanes)", async () => {
      const snapshot = await readSnapshot(repoDir);
      // The lane with a checkpoint (activity) sorts before the activity-less
      // main lane.
      const branches = snapshot.lanes.map((l) => l.branch);
      expect(branches.indexOf("feature/x")).toBeLessThan(
        branches.indexOf("main"),
      );
    });

    test("surfaces soft-degradation warnings at the snapshot level", async () => {
      const snapshot = await readSnapshot(repoDir);
      // The checkpoints branch does not exist here, so the checkpoint metadata
      // lookup degrades soft into a warning rather than throwing.
      expect(snapshot.warnings.length).toBeGreaterThan(0);
    });
  });

  describe("on a non-git directory", () => {
    let plainDir: string;

    beforeAll(async () => {
      plainDir = await makeTempDir("entire-view-reader-plain-");
    });

    afterAll(async () => {
      await rm(plainDir, { recursive: true, force: true });
    });

    test("rejects with a clear not-a-git-repo error", async () => {
      expect(readSnapshot(plainDir)).rejects.toThrow(/not a git repository/i);
    });
  });
});
