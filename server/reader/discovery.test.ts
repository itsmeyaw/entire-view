import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverLanes } from "./discovery";
import type { Lane } from "@/shared/snapshot";

/** Run a git command in `cwd`, optionally piping `input` to stdin. */
async function git(
  cwd: string,
  args: string[],
  input?: string,
): Promise<string> {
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
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
  }
  return stdout;
}

/** Run git with an isolated index file (for building the checkpoints tree). */
async function gitWithIndex(
  cwd: string,
  indexFile: string,
  args: string[],
): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_INDEX_FILE: indexFile },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
  }
  return stdout;
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
}

/** Create a commit on the current branch, optionally with a trailer body. */
async function commit(
  dir: string,
  subject: string,
  trailer?: string,
): Promise<void> {
  const args = ["commit", "--allow-empty", "-q", "-m", subject];
  if (trailer) args.push("-m", trailer);
  await git(dir, args);
}

/**
 * Build/replace the `entire/checkpoints/v1` branch from a path->content map,
 * using an isolated temp index so the working tree is never touched.
 */
async function writeCheckpointsBranch(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  const indexFile = join(dir, ".git", "entire-view-test-index");
  await rm(indexFile, { force: true });
  for (const [path, content] of Object.entries(files)) {
    const blob = (await git(dir, ["hash-object", "-w", "--stdin"], content)).trim();
    await gitWithIndex(dir, indexFile, [
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blob},${path}`,
    ]);
  }
  const tree = (await gitWithIndex(dir, indexFile, ["write-tree"])).trim();
  const commitSha = (
    await gitWithIndex(dir, indexFile, ["commit-tree", tree, "-m", "checkpoints"])
  ).trim();
  await git(dir, ["update-ref", "refs/heads/entire/checkpoints/v1", commitSha]);
  await rm(indexFile, { force: true });
}

const HEX_ID = "4c79817c4e8d";
const ULID_ID = "01KVBJCWYA4YW6J5M9GP655HZN";

function dirMetadata(id: string, strategy = "manual-commit"): string {
  return JSON.stringify({
    cli_version: "0.8.42",
    checkpoint_id: id,
    strategy,
    token_usage: {
      input_tokens: 1,
      cache_creation_tokens: 0,
      cache_read_tokens: 0,
      output_tokens: 2,
      api_call_count: 1,
    },
  });
}

function sessionMetadata(id: string, createdAt: string): string {
  return JSON.stringify({
    checkpoint_id: id,
    session_id: "s-1",
    created_at: createdAt,
    agent: "Claude Code",
  });
}

function laneByBranch(lanes: Lane[], branch: string): Lane | undefined {
  return lanes.find((l) => l.branch === branch);
}

describe("discoverLanes", () => {
  let repo: string;
  let worktreeDir: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-discovery-"));
    await initRepo(repo);
    await commit(repo, "init"); // main, no entire data

    // entire-data-only branch (hex id), not checked out anywhere.
    await git(repo, ["branch", "feature/entire-hex", "main"]);
    await git(repo, ["checkout", "-q", "feature/entire-hex"]);
    await commit(repo, "hex work", `Entire-Checkpoint: ${HEX_ID}`);

    // entire-data-only branch (ULID id).
    await git(repo, ["checkout", "-q", "main"]);
    await git(repo, ["branch", "feature/entire-ulid", "main"]);
    await git(repo, ["checkout", "-q", "feature/entire-ulid"]);
    await commit(repo, "ulid work", `Entire-Checkpoint: ${ULID_ID}`);

    // stale branch: no worktree, no entire data -> must be omitted.
    await git(repo, ["checkout", "-q", "main"]);
    await git(repo, ["branch", "feature/stale", "main"]);

    // worktree-only branch: checked out in a separate worktree, no entire data.
    await git(repo, ["branch", "feature/worktree-only", "main"]);
    worktreeDir = await mkdtemp(join(tmpdir(), "entire-view-wt-"));
    await rm(worktreeDir, { recursive: true, force: true });
    await git(repo, ["worktree", "add", "-q", worktreeDir, "feature/worktree-only"]);

    // Committed checkpoint metadata for both ids (mixed formats).
    await writeCheckpointsBranch(repo, {
      "4c/79817c4e8d/metadata.json": dirMetadata(HEX_ID),
      "4c/79817c4e8d/0/metadata.json": sessionMetadata(
        HEX_ID,
        "2026-07-09T10:00:00.000Z",
      ),
      "01/KVBJCWYA4YW6J5M9GP655HZN/metadata.json": dirMetadata(ULID_ID),
      "01/KVBJCWYA4YW6J5M9GP655HZN/0/metadata.json": sessionMetadata(
        ULID_ID,
        "2026-07-09T11:00:00.000Z",
      ),
    });
  });

  afterAll(async () => {
    await git(repo, ["worktree", "remove", "--force", worktreeDir]).catch(
      () => {},
    );
    await rm(repo, { recursive: true, force: true });
    await rm(worktreeDir, { recursive: true, force: true });
  });

  test("omits stale branches with no worktree and no entire data", async () => {
    const { lanes } = await discoverLanes(repo);
    expect(laneByBranch(lanes, "feature/stale")).toBeUndefined();
  });

  test("never surfaces the internal entire/checkpoints/v1 branch as a lane", async () => {
    const { lanes } = await discoverLanes(repo);
    expect(laneByBranch(lanes, "entire/checkpoints/v1")).toBeUndefined();
  });

  test("surfaces a worktree-only branch with its worktree path and no entire data", async () => {
    const { lanes } = await discoverLanes(repo);
    const lane = laneByBranch(lanes, "feature/worktree-only");
    expect(lane).toBeDefined();
    expect(lane?.hasEntireData).toBe(false);
    expect(lane?.worktreePath).toBeDefined();
    expect(lane?.status).toBe("idle");
    expect(lane?.latestCheckpoint).toBeUndefined();
  });

  test("surfaces an entire-data-only branch with its latest checkpoint (hex id)", async () => {
    const { lanes } = await discoverLanes(repo);
    const lane = laneByBranch(lanes, "feature/entire-hex");
    expect(lane).toBeDefined();
    expect(lane?.hasEntireData).toBe(true);
    expect(lane?.status).toBe("committed");
    expect(lane?.latestCheckpoint?.id).toBe(HEX_ID);
    expect(lane?.latestCheckpoint?.createdAt).toBe("2026-07-09T10:00:00.000Z");
    expect(lane?.worktreePath).toBeUndefined();
  });

  test("handles ULID checkpoint ids as well as legacy hex", async () => {
    const { lanes } = await discoverLanes(repo);
    const lane = laneByBranch(lanes, "feature/entire-ulid");
    expect(lane?.latestCheckpoint?.id).toBe(ULID_ID);
    expect(lane?.latestCheckpoint?.createdAt).toBe("2026-07-09T11:00:00.000Z");
  });

  test("computes commits-ahead-of-base against the default branch", async () => {
    const { lanes } = await discoverLanes(repo);
    const lane = laneByBranch(lanes, "feature/entire-hex");
    expect(lane?.base).toBe("main");
    expect(lane?.commitsAhead).toBe(1);
  });
});

describe("discoverLanes fail-soft", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-discovery-soft-"));
    await initRepo(repo);
    await commit(repo, "init");
    await git(repo, ["branch", "feature/broken", "main"]);
    await git(repo, ["checkout", "-q", "feature/broken"]);
    await commit(repo, "broken work", `Entire-Checkpoint: ${HEX_ID}`);
    await git(repo, ["checkout", "-q", "main"]);
    // Checkpoint metadata is present but NOT valid JSON (newer/unknown format).
    await writeCheckpointsBranch(repo, {
      "4c/79817c4e8d/metadata.json": "{ this is not valid json",
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("keeps the lane and flags a warning when checkpoint metadata is unparseable", async () => {
    const { lanes, warnings } = await discoverLanes(repo);
    const lane = laneByBranch(lanes, "feature/broken");
    expect(lane).toBeDefined();
    expect(lane?.hasEntireData).toBe(true);
    // Lane still renders with at least the id, rather than crashing.
    expect(lane?.latestCheckpoint?.id).toBe(HEX_ID);
    // The degradation is surfaced both per-lane and at the snapshot level.
    expect((lane?.warnings ?? []).length).toBeGreaterThan(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  test("does not throw when the checkpoints branch is absent entirely", async () => {
    const bare = await mkdtemp(join(tmpdir(), "entire-view-discovery-bare-"));
    await initRepo(bare);
    await commit(bare, "init");
    await git(bare, ["branch", "feature/refs-only", "main"]);
    await git(bare, ["checkout", "-q", "feature/refs-only"]);
    await commit(bare, "work", `Entire-Checkpoint: ${HEX_ID}`);
    await git(bare, ["checkout", "-q", "main"]);

    const { lanes, warnings } = await discoverLanes(bare);
    const lane = laneByBranch(lanes, "feature/refs-only");
    expect(lane?.hasEntireData).toBe(true);
    expect(lane?.latestCheckpoint?.id).toBe(HEX_ID);
    expect(warnings.length).toBeGreaterThan(0);

    await rm(bare, { recursive: true, force: true });
  });
});
