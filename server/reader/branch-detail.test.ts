import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBranchDetail } from "./branch-detail";
import { resolveRepoRoot } from "./index";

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

async function commit(
  dir: string,
  subject: string,
  trailer?: string,
): Promise<void> {
  const args = ["commit", "--allow-empty", "-q", "-m", subject];
  if (trailer) args.push("-m", trailer);
  await git(dir, args);
}

async function writeCheckpointsBranch(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  const indexFile = join(dir, ".git", "entire-view-bd-test-index");
  await rm(indexFile, { force: true });
  for (const [path, content] of Object.entries(files)) {
    const blob = (
      await git(dir, ["hash-object", "-w", "--stdin"], content)
    ).trim();
    await gitWithIndex(dir, indexFile, [
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blob},${path}`,
    ]);
  }
  const tree = (await gitWithIndex(dir, indexFile, ["write-tree"])).trim();
  const commitSha = (
    await gitWithIndex(dir, indexFile, [
      "commit-tree",
      tree,
      "-m",
      "checkpoints",
    ])
  ).trim();
  await git(dir, ["update-ref", "refs/heads/entire/checkpoints/v1", commitSha]);
  await rm(indexFile, { force: true });
}

const CP1 = "aaaaaaaaaaaa"; // 12-hex
const CP2 = "bbbbbbbbbbbb"; // 12-hex

function dirMetadata(
  id: string,
  opts: {
    tokens: {
      input: number;
      cacheCreation: number;
      cacheRead: number;
      output: number;
      apiCalls: number;
    };
    filesTouched: string[] | null;
    sessions: number;
    strategy?: string;
  },
): string {
  return JSON.stringify({
    cli_version: "0.8.42",
    checkpoint_id: id,
    strategy: opts.strategy ?? "manual-commit",
    files_touched: opts.filesTouched,
    sessions: Array.from({ length: opts.sessions }, (_, i) => ({
      metadata: `/${id.slice(0, 2)}/${id.slice(2)}/${i}/metadata.json`,
    })),
    token_usage: {
      input_tokens: opts.tokens.input,
      cache_creation_tokens: opts.tokens.cacheCreation,
      cache_read_tokens: opts.tokens.cacheRead,
      output_tokens: opts.tokens.output,
      api_call_count: opts.tokens.apiCalls,
    },
  });
}

function sessionMetadata(id: string, createdAt: string, sessionId: string): string {
  return JSON.stringify({
    checkpoint_id: id,
    session_id: sessionId,
    created_at: createdAt,
    agent: "Claude Code",
  });
}

describe("readBranchDetail — known feature-branch state", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-branch-detail-"));
    await initRepo(repo);
    await commit(repo, "init"); // main base

    await git(repo, ["checkout", "-q", "-b", "feature/work"]);
    await commit(repo, "first change", `Entire-Checkpoint: ${CP1}`);
    await commit(repo, "second change", `Entire-Checkpoint: ${CP2}`);
    await git(repo, ["checkout", "-q", "main"]);

    await writeCheckpointsBranch(repo, {
      [`${CP1.slice(0, 2)}/${CP1.slice(2)}/metadata.json`]: dirMetadata(CP1, {
        tokens: {
          input: 100,
          cacheCreation: 10,
          cacheRead: 5,
          output: 20,
          apiCalls: 2,
        },
        filesTouched: ["a.ts", "b.ts"],
        sessions: 1,
      }),
      [`${CP1.slice(0, 2)}/${CP1.slice(2)}/0/metadata.json`]: sessionMetadata(
        CP1,
        "2026-07-09T10:00:00.000Z",
        "sess-1",
      ),
      [`${CP2.slice(0, 2)}/${CP2.slice(2)}/metadata.json`]: dirMetadata(CP2, {
        tokens: {
          input: 200,
          cacheCreation: 20,
          cacheRead: 15,
          output: 40,
          apiCalls: 3,
        },
        // overlapping file "b.ts" should be de-duplicated in the distinct count.
        filesTouched: ["b.ts", "c.ts"],
        sessions: 2,
      }),
      [`${CP2.slice(0, 2)}/${CP2.slice(2)}/0/metadata.json`]: sessionMetadata(
        CP2,
        "2026-07-09T11:00:00.000Z",
        "sess-2",
      ),
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("resolves the base branch and commits-ahead with their messages", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    expect(detail.branch).toBe("feature/work");
    expect(detail.base).toBe("main");
    expect(detail.commitsAhead.map((c) => c.subject)).toEqual([
      "second change",
      "first change",
    ]);
    // each commit-ahead carries its linked checkpoint id
    expect(detail.commitsAhead[0].checkpointId).toBe(CP2);
    expect(detail.commitsAhead[1].checkpointId).toBe(CP1);
  });

  test("aggregates token usage across the branch's checkpoints", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    expect(detail.stats.totalTokens).toEqual({
      inputTokens: 300,
      cacheCreationTokens: 30,
      cacheReadTokens: 20,
      outputTokens: 60,
      apiCallCount: 5,
    });
  });

  test("counts distinct files touched across checkpoints", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    // union of {a,b} and {b,c} = {a,b,c}
    expect(detail.stats.filesTouchedCount).toBe(3);
  });

  test("counts sessions across the branch's checkpoints", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    expect(detail.stats.sessionCount).toBe(3); // 1 + 2
  });

  test("reports the checkpoint count", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    expect(detail.stats.checkpointCount).toBe(2);
  });

  test("builds a timeline of the branch's checkpoints and commits (newest first)", async () => {
    const detail = await readBranchDetail(repo, "feature/work");
    const kinds = detail.timeline.map((e) => e.kind);
    // 2 commits ahead + 2 checkpoints
    expect(detail.timeline.length).toBe(4);
    expect(kinds).toContain("commit");
    expect(kinds).toContain("checkpoint");
    // timeline is ordered newest-first by timestamp
    const times = detail.timeline
      .map((e) =>
        e.kind === "checkpoint"
          ? Date.parse(e.checkpoint.createdAt ?? "")
          : Date.parse(e.commit.committedAt ?? ""),
      )
      .filter((n) => !Number.isNaN(n));
    const sorted = [...times].sort((a, b) => b - a);
    expect(times).toEqual(sorted);
  });
});

describe("readBranchDetail — fail-soft", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-branch-detail-soft-"));
    await initRepo(repo);
    await commit(repo, "init");
    await git(repo, ["checkout", "-q", "-b", "feature/broken"]);
    await commit(repo, "broken", `Entire-Checkpoint: ${CP1}`);
    await git(repo, ["checkout", "-q", "main"]);
    await writeCheckpointsBranch(repo, {
      [`${CP1.slice(0, 2)}/${CP1.slice(2)}/metadata.json`]:
        "{ not valid json at all",
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("still yields a BranchDetail with a warning when checkpoint metadata is malformed", async () => {
    const detail = await readBranchDetail(repo, "feature/broken");
    expect(detail.branch).toBe("feature/broken");
    expect(detail.commitsAhead.length).toBe(1);
    expect((detail.warnings ?? []).length).toBeGreaterThan(0);
    // aggregate stats degrade to zeros rather than throwing
    expect(detail.stats.filesTouchedCount).toBe(0);
    expect(detail.stats.totalTokens.inputTokens).toBe(0);
  });
});

describe("readBranchDetail — trail (#8)", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-branch-detail-trail-"));
    await initRepo(repo);
    await commit(repo, "init");
    await git(repo, ["checkout", "-q", "-b", "feature/has-trail"]);
    await commit(repo, "work");
    await git(repo, ["checkout", "-q", "-b", "feature/no-trail"]);
    await commit(repo, "other work");
    await git(repo, ["checkout", "-q", "main"]);
    // Only feature/has-trail gets a trail file on the checkpoints branch.
    await writeCheckpointsBranch(repo, {
      "trails/feature/has-trail.json": JSON.stringify({
        summary: "This branch's trail summary.",
        risk: "low",
        review_findings: [{ body: "LGTM", severity: "low" }],
        security_notes: ["no secrets"],
      }),
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("populates detail.trail when the branch has a trail", async () => {
    const detail = await readBranchDetail(repo, "feature/has-trail");
    expect(detail.trail).toBeDefined();
    expect(detail.trail?.summary).toBe("This branch's trail summary.");
    expect(detail.trail?.risk).toBe("low");
    expect(detail.trail?.reviewFindings?.length).toBe(1);
    expect(detail.trail?.securityNotes).toEqual(["no secrets"]);
  });

  test("omits detail.trail when the branch has no trail data", async () => {
    const detail = await readBranchDetail(repo, "feature/no-trail");
    expect(detail.trail).toBeUndefined();
    // branch detail is otherwise still valid
    expect(detail.branch).toBe("feature/no-trail");
  });
});

describe("readBranchDetail — built-in real fixture (this repo)", () => {
  test("computes correct aggregate stats for main's committed checkpoint", async () => {
    const root = await resolveRepoRoot(import.meta.dir);
    expect(root).toBeDefined();
    const detail = await readBranchDetail(root as string, "main");

    // main carries exactly one checkpoint via trailer: 90bb4c56307d.
    const cp = detail.timeline.find(
      (e) => e.kind === "checkpoint" && e.checkpoint.id === "90bb4c56307d",
    );
    expect(cp).toBeDefined();
    // Aggregate stats are computed from this repo's real committed checkpoints.
    // The exact magnitudes drift as the repo accrues more `entire` data, so we
    // assert the invariants the reader guarantees rather than pinned numbers:
    // stats are populated (positive) and internally consistent.
    expect(detail.stats.checkpointCount).toBeGreaterThan(0);
    expect(detail.stats.sessionCount).toBeGreaterThanOrEqual(
      detail.stats.checkpointCount,
    );
    expect(detail.stats.totalTokens.inputTokens).toBeGreaterThan(0);
    expect(detail.stats.filesTouchedCount).toBeGreaterThan(0);
  });
});
