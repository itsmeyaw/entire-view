import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChangeStream, type ChangeEvent } from "./watch";

/** Run a git command in `cwd`; throws on failure. */
async function git(cwd: string, args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed (${code})`);
}

function sessionsDir(dir: string): string {
  return join(dir, ".git", "entire-sessions");
}

async function writeSession(dir: string, id: string, body: unknown): Promise<void> {
  const dest = sessionsDir(dir);
  await mkdir(dest, { recursive: true });
  await writeFile(join(dest, `${id}.json`), JSON.stringify(body));
}

/** Wait until `predicate` is true or `timeoutMs` elapses. */
async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("createChangeStream", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "entire-view-watch-"));
    await git(dir, ["init", "-q", "-b", "main"]);
    await git(dir, ["config", "user.email", "t@example.com"]);
    await git(dir, ["config", "user.name", "Test"]);
    await git(dir, ["config", "commit.gpgsign", "false"]);
    await git(dir, ["commit", "--allow-empty", "-q", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("does not emit before anything changes", async () => {
    const events: ChangeEvent[] = [];
    const stream = createChangeStream({ repoDir: dir, pollMs: 30 });
    stream.subscribe((e) => events.push(e));

    // Give it a few poll cycles with no mutations.
    await new Promise((r) => setTimeout(r, 150));
    expect(events.length).toBe(0);

    stream.close();
  });

  test("emits a change event when a session file is written", async () => {
    const events: ChangeEvent[] = [];
    const stream = createChangeStream({ repoDir: dir, pollMs: 30 });
    stream.subscribe((e) => events.push(e));

    // Let the baseline fingerprint settle, then mutate.
    await new Promise((r) => setTimeout(r, 60));
    await writeSession(dir, "aaaa", { session_id: "aaaa", branch: "main", phase: "active" });

    await waitFor(() => events.length > 0);
    expect(events[0].reasons).toContain("sessions");

    stream.close();
  });

  test("emits a change event when the checkpoints ref moves", async () => {
    const events: ChangeEvent[] = [];
    const stream = createChangeStream({ repoDir: dir, pollMs: 30 });
    stream.subscribe((e) => events.push(e));

    await new Promise((r) => setTimeout(r, 60));
    // Point the checkpoints ref at a new commit.
    await git(dir, ["commit", "--allow-empty", "-q", "-m", "cp"]);
    const sha = (
      await (async () => {
        const proc = Bun.spawn(["git", "rev-parse", "HEAD"], { cwd: dir, stdout: "pipe" });
        return new Response(proc.stdout).text();
      })()
    ).trim();
    await git(dir, ["update-ref", "refs/heads/entire/checkpoints/v1", sha]);

    await waitFor(() => events.some((e) => e.reasons.includes("checkpoints-ref")));
    stream.close();
  });

  test("stops emitting after close()", async () => {
    const events: ChangeEvent[] = [];
    const stream = createChangeStream({ repoDir: dir, pollMs: 30 });
    stream.subscribe((e) => events.push(e));
    await new Promise((r) => setTimeout(r, 60));
    stream.close();

    const countAfterClose = events.length;
    await writeSession(dir, "bbbb", { session_id: "bbbb", branch: "main" });
    await new Promise((r) => setTimeout(r, 150));
    expect(events.length).toBe(countAfterClose);
  });
});
