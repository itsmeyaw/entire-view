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

    test("returns a valid empty snapshot with no lanes", async () => {
      const snapshot = await readSnapshot(repoDir);

      expect(snapshot.lanes).toEqual([]);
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
