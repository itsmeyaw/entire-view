import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

  describe("session enrichment (#5)", () => {
    // The entire-view repo itself carries real committed `entire` data on
    // `entire/checkpoints/v1`, so we read the snapshot for THIS repo and assert
    // that lanes with a latest checkpoint are enriched with session summaries.
    // Kept read-only; no temp repo needed.
    const repoRoot = join(import.meta.dir, "..", "..");

    test("attaches session summaries to a lane that has a latest checkpoint", async () => {
      const snapshot = await readSnapshot(repoRoot);
      const withCheckpoint = snapshot.lanes.find(
        (l) => l.latestCheckpoint !== undefined,
      );
      // This repo has committed checkpoints, so at least one such lane exists.
      expect(withCheckpoint).toBeDefined();
      expect(Array.isArray(withCheckpoint?.sessions)).toBe(true);
      expect((withCheckpoint?.sessions ?? []).length).toBeGreaterThan(0);
      const session = withCheckpoint?.sessions?.[0];
      // Full ids, not truncated.
      expect(session?.checkpointId).toBe(withCheckpoint?.latestCheckpoint?.id);
      expect(typeof session?.index).toBe("number");
    });
  });

  describe("live-session enrichment (#7)", () => {
    let repoDir: string;

    async function git(cwd: string, args: string[]) {
      const proc = Bun.spawn(["git", ...args], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      const code = await proc.exited;
      if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code})`);
    }

    beforeAll(async () => {
      repoDir = await makeTempDir("entire-view-reader-live-");
      await git(repoDir, ["init", "-q", "-b", "main"]);
      // Write a live session-state file in the git common dir for `main`.
      const sessionsDir = join(repoDir, ".git", "entire-sessions");
      await mkdir(sessionsDir, { recursive: true });
      await writeFile(
        join(sessionsDir, "11111111-2222-3333-4444-555555555555.json"),
        JSON.stringify({
          session_id: "11111111-2222-3333-4444-555555555555",
          branch: "main",
          phase: "active",
          turn_id: "abc123",
          last_prompt: "keep going",
          agent_type: "Claude Code",
        }),
      );
    });

    afterAll(async () => {
      await rm(repoDir, { recursive: true, force: true });
    });

    test("promotes the lane with a live session to status 'live' and attaches it", async () => {
      const snapshot = await readSnapshot(repoDir);
      const main = snapshot.lanes.find((l) => l.branch === "main");
      expect(main).toBeDefined();
      expect(main?.status).toBe("live");
      expect(main?.liveSessions).toHaveLength(1);
      expect(main?.liveSessions?.[0].turnId).toBe("abc123");
      // Live lanes sort first.
      expect(snapshot.lanes[0].branch).toBe("main");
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
