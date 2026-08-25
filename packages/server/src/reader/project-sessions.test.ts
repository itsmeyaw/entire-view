import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { groupSessionSegments, readLogicalSessions, readProject } from "./project-sessions";
import { appRouter } from "../router";

const CP_A = "aaaaaaaaaaaa";
const CP_B = "bbbbbbbbbbbb";
const repos: string[] = [];

async function git(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  return stdout.trim();
}

async function fixtureRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "entire-view-logical-sessions-"));
  repos.push(repo);
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "test@example.com"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["commit", "--allow-empty", "-qm", "init"]);
  await git(repo, ["checkout", "-qb", "feature/sessions"]);
  await git(repo, ["commit", "--allow-empty", "-qm", "first", "-m", `Entire-Checkpoint: ${CP_A}`]);
  const detachedHead = await git(repo, ["rev-parse", "HEAD"]);
  await git(repo, ["commit", "--allow-empty", "-qm", "second", "-m", `Entire-Checkpoint: ${CP_B}`]);
  await git(repo, ["checkout", "-q", "main"]);
  await git(repo, ["merge", "--no-ff", "-qm", "merge feature", "feature/sessions"]);

  await git(repo, ["checkout", "--orphan", "entire/checkpoints/v1"]);
  const checkpointMetadata: [string, Record<string, unknown>[]][] = [
    [CP_A, [{ session_id: "shared", checkpoint_id: "malformed", first_prompt: "  Build the reader  ", agent: "Claude", model: "opus" }, { session_id: "other", intent: "recorded intent" }]],
    [CP_B, [{ session_id: "shared", prompt: "later prompt" }, {}]],
  ];
  for (const [checkpoint, metadata] of checkpointMetadata) {
    for (const [index, value] of metadata.entries()) {
      const dir = join(repo, checkpoint.slice(0, 2), checkpoint.slice(2), String(index));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "metadata.json"), JSON.stringify(value));
    }
  }
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "checkpoint data"]);
  await git(repo, ["checkout", "-q", "main"]);
  await git(repo, ["worktree", "add", "-q", "-b", "linked", join(repo, "linked")]);
  await git(repo, ["worktree", "add", "-q", "--detach", join(repo, "detached"), detachedHead]);
  return repo;
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((repo) => rm(repo, { recursive: true, force: true })));
});

describe("groupSessionSegments", () => {
  test("groups exact non-empty IDs while keeping anonymous segments separate", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same", agent: "Claude" },
      { checkpointId: "checkpoint-b", index: 1, sessionId: "same", model: "opus" },
      { checkpointId: "checkpoint-a", index: 2, sessionId: "" },
      { checkpointId: "checkpoint-b", index: 2 },
    ]);

    expect(sessions).toEqual([
      expect.objectContaining({ id: "session:same", checkpointCount: 2, degraded: false }),
      expect.objectContaining({ id: "anonymous:checkpoint-a:2", checkpointCount: 1, degraded: true }),
      expect.objectContaining({ id: "anonymous:checkpoint-b:2", checkpointCount: 1, degraded: true }),
    ]);
  });

  test("deduplicates the same committed segment discovered through multiple refs", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same" },
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same" },
    ]);
    expect(sessions).toEqual([expect.objectContaining({ id: "session:same", checkpointCount: 1 })]);
  });

  test("preserves whitespace-bearing raw IDs and keeps anonymous addresses disjoint", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "checkpoint-a", index: 0, sessionId: " id " },
      { checkpointId: "checkpoint-a", index: 1, sessionId: "anonymous:checkpoint-a:2" },
      { checkpointId: "checkpoint-a", index: 2, sessionId: "" },
    ]);
    expect(sessions.map((session) => session.id)).toEqual([
      "session: id ",
      "session:anonymous:checkpoint-a:2",
      "anonymous:checkpoint-a:2",
    ]);
  });

  test("uses user prompt, then intent, then a shortened raw ID as deterministic titles", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "c", index: 0, sessionId: "abcdefghijklmnop" },
      { checkpointId: "b", index: 0, sessionId: "intent", intent: "  recorded intent  " },
      { checkpointId: "a", index: 0, sessionId: "prompt", prompt: "  user prompt  " },
    ]);

    expect(sessions.map((session) => session.title)).toEqual([
      "recorded intent",
      "Session abcdefghijkl",
      "user prompt",
    ]);
  });
});

describe("readLogicalSessions", () => {
  test("globally groups checkpoints and preserves linked and detached worktree context", async () => {
    const repo = await fixtureRepo();

    const { sessions, warnings } = await readLogicalSessions(repo, 10);

    expect(warnings).toEqual([]);
    expect(sessions.map((session) => ({ id: session.id, title: session.title, checkpointCount: session.checkpointCount }))).toEqual([
      { id: "session:shared", title: "Build the reader", checkpointCount: 2 },
      { id: "session:other", title: "recorded intent", checkpointCount: 1 },
      { id: `anonymous:${CP_B}:1`, title: `Unidentified session ${CP_B}:1`, checkpointCount: 1 },
    ]);
    expect(sessions[0].branchContexts).toEqual(expect.arrayContaining([
      { ref: "main", worktreePath: expect.stringContaining(repo.split("/").pop()!) },
      { ref: "linked", worktreePath: expect.stringMatching(/\/linked$/) },
      { worktreePath: expect.stringMatching(/\/detached$/) },
    ]));
    expect(sessions[0].segments.map((segment) => segment.checkpointId)).toEqual([CP_A, CP_B]);
  });

  test("applies the request limit after grouping a session that spans checkpoints", async () => {
    const repo = await fixtureRepo();

    const { sessions } = await readLogicalSessions(repo, 1);

    expect(sessions).toEqual([expect.objectContaining({ id: "session:shared", checkpointCount: 2 })]);
  });

  test("pages after globally grouping logical sessions without splitting one", async () => {
    const repo = await fixtureRepo();

    const first = await readLogicalSessions(repo, { limit: 1 });
    const second = await readLogicalSessions(repo, { limit: 1, cursor: first.nextCursor });

    expect(first.sessions).toEqual([expect.objectContaining({ id: "session:shared", checkpointCount: 2 })]);
    expect(first.nextCursor).toBe("session:shared");
    expect(second.sessions).toEqual([expect.objectContaining({ id: "session:other", checkpointCount: 1 })]);
  });

  test("searches server-side metadata and composes branch, agent, and model filters", async () => {
    const repo = await fixtureRepo();

    await expect(readLogicalSessions(repo, { limit: 10, search: "shared" })).resolves.toEqual(expect.objectContaining({
      sessions: [expect.objectContaining({ id: "session:shared" })],
    }));
    await expect(readLogicalSessions(repo, { limit: 10, search: CP_B })).resolves.toEqual(expect.objectContaining({
      sessions: expect.arrayContaining([
        expect.objectContaining({ id: "session:shared" }),
        expect.objectContaining({ id: `anonymous:${CP_B}:1` }),
      ]),
    }));
    await expect(readLogicalSessions(repo, { limit: 10, search: "recorded intent" })).resolves.toEqual(expect.objectContaining({
      sessions: [expect.objectContaining({ id: "session:other" })],
    }));
    for (const search of ["Claude", "opus", "feature/sessions"]) {
      await expect(readLogicalSessions(repo, { limit: 10, search })).resolves.toEqual(expect.objectContaining({
        sessions: expect.arrayContaining([expect.objectContaining({ id: "session:shared" })]),
      }));
    }
    await expect(readLogicalSessions(repo, {
      limit: 10,
      branches: ["feature/sessions"],
      agents: ["claude"],
      models: ["opus"],
    })).resolves.toEqual(expect.objectContaining({
      sessions: [expect.objectContaining({ id: "session:shared" })],
    }));
  });

  test("keeps filtered cursor pages disjoint at their boundary", async () => {
    const repo = await fixtureRepo();

    const first = await readLogicalSessions(repo, { limit: 1, branches: ["main"] });
    const second = await readLogicalSessions(repo, { limit: 1, branches: ["main"], cursor: first.nextCursor });

    expect(first.sessions[0]?.id).not.toBe(second.sessions[0]?.id);
    expect([...first.sessions, ...second.sessions].map((session) => session.id)).toEqual([
      "session:shared",
      "session:other",
    ]);
  });

  test("returns an explicit empty page when a cursor is no longer in the filtered result", async () => {
    const repo = await fixtureRepo();

    await expect(readLogicalSessions(repo, { limit: 1, branches: ["main"], cursor: "session:missing" })).resolves.toEqual({
      sessions: [],
      warnings: ["session cursor is no longer available"],
    });
  });

  test("keeps anonymous segments filterable by Branch Context and returns empty matches honestly", async () => {
    const repo = await fixtureRepo();

    await expect(readLogicalSessions(repo, { limit: 10, branches: ["main"], search: CP_B })).resolves.toEqual(expect.objectContaining({
      sessions: expect.arrayContaining([expect.objectContaining({ id: `anonymous:${CP_B}:1`, degraded: true })]),
    }));
    await expect(readLogicalSessions(repo, { limit: 10, search: "does-not-exist" })).resolves.toEqual(expect.objectContaining({ sessions: [] }));
  });

  test("joins only the exact raw live session ID and sorts it first", async () => {
    const repo = await fixtureRepo();
    await mkdir(join(repo, ".git", "entire-sessions"), { recursive: true });
    await writeFile(join(repo, ".git", "entire-sessions", "shared.json"), JSON.stringify({ session_id: "shared", phase: "active" }));
    await writeFile(join(repo, ".git", "entire-sessions", "similar.json"), JSON.stringify({ session_id: " shared", phase: "active" }));

    const { sessions } = await readLogicalSessions(repo, 10);

    expect(sessions[0]).toEqual(expect.objectContaining({ id: "session:shared", status: "live" }));
    expect(sessions.find((session) => session.id === "session:other")?.status).toBe("committed");
    expect(sessions).toContainEqual(expect.objectContaining({ id: "session: shared", status: "live", segments: [], degraded: true }));
  });

  test("surfaces an uncommitted live session with its provisional context", async () => {
    const repo = await fixtureRepo();
    await mkdir(join(repo, ".git", "entire-sessions"), { recursive: true });
    await writeFile(join(repo, ".git", "entire-sessions", "live-only.json"), JSON.stringify({
      session_id: "live-only", last_prompt: "  Build live projection  ", agent_type: "Claude Code",
      branch: "feature/live", worktree_path: "/tmp/live-worktree", checkpoint_count: 0,
    }));

    const { sessions } = await readLogicalSessions(repo, 10);

    expect(sessions[0]).toEqual(expect.objectContaining({
      id: "session:live-only", sessionId: "live-only", title: "Build live projection", agent: "Claude Code",
      status: "live", degraded: true, checkpointCount: 0, segments: [],
      branchContexts: [{ ref: "feature/live", worktreePath: "/tmp/live-worktree" }],
    }));
  });

  test("keeps a live-only session visible before the repository has a commit", async () => {
    const repo = await mkdtemp(join(tmpdir(), "entire-view-live-only-"));
    repos.push(repo);
    await git(repo, ["init", "-q", "-b", "main"]);
    await mkdir(join(repo, ".git", "entire-sessions"), { recursive: true });
    await writeFile(join(repo, ".git", "entire-sessions", "before-first-commit.json"), JSON.stringify({
      session_id: "before-first-commit", last_prompt: "Initial live work", phase: "active",
    }));

    await expect(readLogicalSessions(repo, 10)).resolves.toEqual(expect.objectContaining({
      sessions: [expect.objectContaining({ id: "session:before-first-commit", status: "live", segments: [] })],
    }));
  });

  test("includes a checkpoint reachable only from a tag", async () => {
    const repo = await fixtureRepo();
    await git(repo, ["checkout", "-qb", "tag-only"]);
    await git(repo, ["commit", "--allow-empty", "-qm", "tag only", "-m", "Entire-Checkpoint: cccccccccccc"]);
    await git(repo, ["tag", "checkpoint-only"]);
    await git(repo, ["checkout", "-q", "main"]);
    await git(repo, ["branch", "-D", "tag-only"]);
    await git(repo, ["checkout", "entire/checkpoints/v1"]);
    const dir = join(repo, "cc", "cccccccccc", "0");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "metadata.json"), JSON.stringify({ session_id: "tag-session", prompt: "Tag checkpoint" }));
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-qm", "tag session data"]);
    await git(repo, ["checkout", "-q", "main"]);

    const { sessions } = await readLogicalSessions(repo, 10);

    expect(sessions).toContainEqual(expect.objectContaining({ id: "session:tag-session", branchContexts: [] }));
  });

  test("keeps unaffected sessions and warnings when a committed shard is malformed", async () => {
    const repo = await fixtureRepo();
    await git(repo, ["checkout", "entire/checkpoints/v1"]);
    await writeFile(join(repo, "aa", "aaaaaaaaaa", "1", "metadata.json"), "{not json");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-qm", "malformed metadata"]);
    await git(repo, ["checkout", "-q", "main"]);

    await expect(readLogicalSessions(repo, 10)).resolves.toEqual(expect.objectContaining({
      sessions: expect.arrayContaining([expect.objectContaining({ id: "session:shared" })]),
      warnings: expect.arrayContaining([expect.stringContaining(`checkpoint ${CP_A} session 1: metadata unparseable`)]),
    }));
    const caller = appRouter.createCaller({ repoDir: repo, spawnEditor() {}, editorEnv: {} });
    await expect(caller.sessions({ limit: 10 })).resolves.toEqual(expect.objectContaining({
      sessions: expect.arrayContaining([expect.objectContaining({ id: "session:shared" })]),
      warnings: expect.arrayContaining([expect.stringContaining("metadata unparseable")]),
    }));
  });

  test("keeps a repository without origin local and parses a GitHub origin project identity", async () => {
    const repo = await fixtureRepo();
    await expect(readProject(repo)).resolves.toEqual({ name: "entire-view-logical-sessions-" + repo.split("entire-view-logical-sessions-")[1], repoRoot: repo });
    await git(repo, ["remote", "add", "origin", "git@github.com:entire/view.git"]);
    await expect(readProject(repo)).resolves.toEqual({ name: "view", repoRoot: repo, remote: { owner: "entire", name: "view" } });
  });
});
