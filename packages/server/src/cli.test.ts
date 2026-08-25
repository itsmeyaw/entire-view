import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./cli";

async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

describe("run (CLI entry)", () => {
  describe("outside a git repository", () => {
    let plainDir: string;

    beforeAll(async () => {
      plainDir = await makeTempDir("entire-view-cli-plain-");
    });

    afterAll(async () => {
      await rm(plainDir, { recursive: true, force: true });
    });

    test("returns a non-zero exit code", async () => {
      const result = await run({ cwd: plainDir, port: 0 });

      expect(result.exitCode).not.toBe(0);
    });

    test("reports a clear not-a-git-repository error", async () => {
      const result = await run({ cwd: plainDir, port: 0 });

      expect(result.error).toMatch(/not (a|inside a) git repository/i);
      expect(result.server).toBeUndefined();
    });
  });

  describe("inside a git repository", () => {
    let repoDir: string;

    beforeAll(async () => {
      repoDir = await makeTempDir("entire-view-cli-git-");
      const proc = Bun.spawn(["git", "init", "-q"], { cwd: repoDir });
      if ((await proc.exited) !== 0) throw new Error("git init failed");
    });

    afterAll(async () => {
      await rm(repoDir, { recursive: true, force: true });
    });

    test("starts a localhost server and reports its URL with exit code 0", async () => {
      const result = await run({ cwd: repoDir, port: 0 });

      try {
        expect(result.exitCode).toBe(0);
        expect(result.error).toBeUndefined();
        expect(result.server).toBeDefined();
        expect(result.server?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      } finally {
        result.server?.stop();
      }
    });
  });

  describe("when a version is requested", () => {
    test("returns the version with exit code 0 and no server", async () => {
      const result = await run({ versionRequested: true });

      expect(result.exitCode).toBe(0);
      expect(result.version).toBeDefined();
      expect(result.version).toMatch(/\S/);
      expect(result.server).toBeUndefined();
    });

    test("does not start a server even outside a git repository", async () => {
      // A version request must not touch the repo/git, so an invalid cwd is
      // irrelevant: it still succeeds without a server.
      const result = await run({
        cwd: "/nonexistent-path-for-version-check",
        versionRequested: true,
      });

      expect(result.exitCode).toBe(0);
      expect(result.server).toBeUndefined();
      expect(result.error).toBeUndefined();
    });
  });

  test("uses ENTIRE_VIEW_PORT when no explicit port is supplied", async () => {
    const previous = process.env.ENTIRE_VIEW_PORT;
    process.env.ENTIRE_VIEW_PORT = "0";
    const result = await run({ cwd: process.cwd() });
    try {
      expect(result.exitCode).toBe(0);
      expect(result.server?.port).not.toBe(4517);
    } finally {
      result.server?.stop();
      if (previous === undefined) delete process.env.ENTIRE_VIEW_PORT;
      else process.env.ENTIRE_VIEW_PORT = previous;
    }
  });
});
