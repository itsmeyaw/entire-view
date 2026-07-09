import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type EntireViewServer } from "./server";
import { SNAPSHOT_SCHEMA_VERSION } from "@/shared/snapshot";

async function initGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "entire-view-server-"));
  const proc = Bun.spawn(["git", "init", "-q"], { cwd: dir });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git init failed with code ${code}`);
  return dir;
}

describe("createServer", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;

  beforeAll(async () => {
    repoDir = await initGitRepo();
  });

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("binds to localhost (127.0.0.1) on the requested ephemeral port", () => {
    server = createServer({ repoDir, port: 0 });

    expect(server.hostname).toBe("127.0.0.1");
    // port 0 => OS assigns a real ephemeral port
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
  });

  test("GET /api/snapshot returns a valid domain snapshot as JSON", async () => {
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(new URL("/api/snapshot", server.url));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const snapshot = await res.json();
    // A freshly-inited repo has its default branch checked out, so #3 yields a
    // single idle lane for it and no soft-degradation warnings.
    expect(Array.isArray(snapshot.lanes)).toBe(true);
    expect(snapshot.lanes.length).toBe(1);
    expect(snapshot.lanes[0].hasEntireData).toBe(false);
    expect(snapshot.warnings).toEqual([]);
    expect(snapshot.schemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    expect(typeof snapshot.generatedAt).toBe("string");
    expect(typeof snapshot.repoRoot).toBe("string");
  });

  test("serves the SPA index.html at the root URL", async () => {
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(server.url);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain('<div id="root">');
  });

  test("falls back to index.html for unknown client routes", async () => {
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(new URL("/lanes/some-branch", server.url));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body).toContain('<div id="root">');
  });

  test("returns 404 JSON for unknown /api routes", async () => {
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(new URL("/api/does-not-exist", server.url));

    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});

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

describe("GET /api/branch/:branch", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-branch-api-"));
    await git(repoDir, ["init", "-q", "-b", "main"]);
    await git(repoDir, ["config", "user.email", "t@example.com"]);
    await git(repoDir, ["config", "user.name", "Test"]);
    await git(repoDir, ["config", "commit.gpgsign", "false"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "init"]);
    // A branch with a slash in its name to exercise URL-encoding.
    await git(repoDir, ["checkout", "-q", "-b", "feature/api-branch"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "work"]);
    await git(repoDir, ["checkout", "-q", "main"]);
  });

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("returns branch detail JSON for a selected branch (slash URL-encoded)", async () => {
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(
      new URL(
        `/api/branch/${encodeURIComponent("feature/api-branch")}`,
        server.url,
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const detail = await res.json();
    expect(detail.branch).toBe("feature/api-branch");
    expect(detail.base).toBe("main");
    expect(Array.isArray(detail.commitsAhead)).toBe(true);
    expect(detail.commitsAhead.length).toBe(1);
    expect(detail.commitsAhead[0].subject).toBe("work");
    expect(Array.isArray(detail.timeline)).toBe(true);
    expect(detail.stats.checkpointCount).toBe(0);
    expect(detail.stats.sessionCount).toBe(0);
  });
});

describe("GET /api/events (SSE, #7)", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-sse-"));
    await git(repoDir, ["init", "-q", "-b", "main"]);
    await git(repoDir, ["config", "user.email", "t@example.com"]);
    await git(repoDir, ["config", "user.name", "Test"]);
    await git(repoDir, ["config", "commit.gpgsign", "false"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "init"]);
  });

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  interface SseEvent {
    event: string;
    data: string;
  }

  /**
   * Read SSE frames from `res.body` until `predicate` matches (or timeout).
   * `onEvent` fires after each parsed event so a test can trigger a side effect
   * (e.g. mutate a session file) once the initial snapshot has arrived, all on
   * the SAME reader (the body can only be locked by one reader).
   *
   * NOTE: reads are driven in a tight loop and NEVER raced against a timer —
   * racing `reader.read()` against a timeout abandons the pending read, and the
   * next `read()` call then steals the chunk, silently dropping SSE frames.
   * Instead a wall-clock deadline cancels the reader (unblocking a pending read
   * with `done: true`).
   */
  async function readEvents(
    res: Response,
    predicate: (events: SseEvent[]) => boolean,
    onEvent?: (event: SseEvent, all: SseEvent[]) => void,
    timeoutMs = 4000,
  ): Promise<SseEvent[]> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const events: SseEvent[] = [];
    let buffer = "";
    let done = false;

    // A hard deadline that cancels the reader, unblocking any pending read.
    const timer = setTimeout(() => {
      void reader.cancel();
    }, timeoutMs);

    try {
      while (!done) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });

        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let event = "message";
          const dataLines: string[] = [];
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            const evt = { event, data: dataLines.join("\n") };
            events.push(evt);
            onEvent?.(evt, events);
          }
        }
        if (predicate(events)) {
          done = true;
        }
      }
    } catch {
      // reader.cancel() from the deadline rejects the pending read — expected.
    } finally {
      clearTimeout(timer);
      await reader.cancel().catch(() => {});
    }
    return events;
  }

  test("streams text/event-stream and sends an initial snapshot event", async () => {
    server = createServer({ repoDir, port: 0, pollMs: 40 });

    const res = await fetch(new URL("/api/events", server.url), {
      headers: { accept: "text/event-stream" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = await readEvents(res, (evts) =>
      evts.some((e) => e.event === "snapshot"),
    );
    const snap = events.find((e) => e.event === "snapshot");
    expect(snap).toBeDefined();
    const parsed = JSON.parse(snap!.data);
    expect(parsed.schemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    expect(Array.isArray(parsed.lanes)).toBe(true);
  });

  test("emits a fresh snapshot event when a session file is written", async () => {
    server = createServer({ repoDir, port: 0, pollMs: 40 });

    const res = await fetch(new URL("/api/events", server.url), {
      headers: { accept: "text/event-stream" },
    });

    // On the SAME reader: after the FIRST snapshot arrives, mutate a session
    // file; the watcher should then push a SECOND, updated snapshot.
    let mutated = false;
    const events = await readEvents(
      res,
      (evts) => evts.filter((e) => e.event === "snapshot").length >= 2,
      (_evt, all) => {
        if (!mutated && all.some((e) => e.event === "snapshot")) {
          mutated = true;
          const sessionsDir = join(repoDir, ".git", "entire-sessions");
          void mkdir(sessionsDir, { recursive: true }).then(() =>
            writeFile(
              join(sessionsDir, "22222222-3333-4444-5555-666666666666.json"),
              JSON.stringify({
                session_id: "22222222-3333-4444-5555-666666666666",
                branch: "main",
                phase: "active",
                turn_id: "live-turn",
              }),
            ),
          );
        }
      },
    );

    const snaps = events.filter((e) => e.event === "snapshot");
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    const latest = JSON.parse(snaps[snaps.length - 1].data);
    const liveLane = latest.lanes.find(
      (l: { status?: string }) => l.status === "live",
    );
    expect(liveLane).toBeDefined();
    expect(liveLane.liveSessions[0].turnId).toBe("live-turn");
  });
});

describe("GET /api/session/:checkpointId/:index (#5)", () => {
  let server: EntireViewServer | undefined;

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  test("returns a session transcript for a real committed checkpoint", async () => {
    // The entire-view repo itself carries real committed session data; serve it.
    const repoDir = join(import.meta.dir, "..");
    server = createServer({ repoDir, port: 0 });

    // Discover a real (checkpointId, index) from the snapshot.
    const snapRes = await fetch(new URL("/api/snapshot", server.url));
    const snapshot = await snapRes.json();
    const lane = snapshot.lanes.find(
      (l: { sessions?: unknown[] }) => Array.isArray(l.sessions) && l.sessions.length > 0,
    );
    expect(lane).toBeDefined();
    const session = lane.sessions[0];

    const res = await fetch(
      new URL(
        `/api/session/${encodeURIComponent(session.checkpointId)}/${session.index}`,
        server.url,
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");

    const transcript = await res.json();
    expect(transcript.session.checkpointId).toBe(session.checkpointId);
    expect(transcript.session.index).toBe(session.index);
    expect(Array.isArray(transcript.items)).toBe(true);
    expect(Array.isArray(transcript.warnings)).toBe(true);
  });

  test("returns 400 for a non-numeric session index", async () => {
    const repoDir = join(import.meta.dir, "..");
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(
      new URL("/api/session/4c79817c4e8d/not-a-number", server.url),
    );
    expect(res.status).toBe(400);
  });

  test("returns a fail-soft empty transcript (200) for an unknown checkpoint", async () => {
    const repoDir = join(import.meta.dir, "..");
    server = createServer({ repoDir, port: 0 });

    const res = await fetch(
      new URL("/api/session/ffffffffffff/0", server.url),
    );
    // The reader never throws; it returns an empty transcript + warnings.
    expect(res.status).toBe(200);
    const transcript = await res.json();
    expect(transcript.items).toEqual([]);
    expect(transcript.warnings.length).toBeGreaterThan(0);
  });
});

describe("GET /api/commit/:checkpointId (#6)", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;
  const CP = "90bb4c56307d";

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-commit-api-"));
    await git(repoDir, ["init", "-q", "-b", "main"]);
    await git(repoDir, ["config", "user.email", "t@example.com"]);
    await git(repoDir, ["config", "user.name", "Test"]);
    await git(repoDir, ["config", "commit.gpgsign", "false"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "base"]);
    await git(repoDir, ["checkout", "-q", "-b", "feature/land"]);
    await Bun.write(join(repoDir, "a.txt"), "one\ntwo\n");
    await git(repoDir, ["add", "."]);
    const msg = [
      "feat: landing",
      "",
      `Entire-Checkpoint: ${CP}`,
      "Entire-Strategy: manual-commit",
      "Entire-Attribution: 73% agent (146/200 lines)",
    ].join("\n");
    await git(repoDir, ["commit", "-q", "-m", msg]);
    await git(repoDir, ["checkout", "-q", "main"]);
  });

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("returns the landing commit with trailers, attribution, and diffs", async () => {
    server = createServer({ repoDir, port: 0 });
    const res = await fetch(new URL(`/api/commit/${CP}`, server.url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const lc = await res.json();
    expect(lc.checkpointId).toBe(CP);
    expect(lc.subject).toBe("feat: landing");
    expect(lc.trailers.checkpoint).toBe(CP);
    expect(lc.trailers.strategy).toBe("manual-commit");
    expect(lc.attribution.agentPercentage).toBe(73);
    expect(Array.isArray(lc.files)).toBe(true);
    expect(lc.files.some((f: { path: string }) => f.path === "a.txt")).toBe(true);
    expect(lc.base).toBe("main");
  });

  test("returns 404 JSON for a checkpoint with no landing commit (fail-soft)", async () => {
    server = createServer({ repoDir, port: 0 });
    const res = await fetch(
      new URL("/api/commit/ffffffffffff", server.url),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});

/* ==========================================================================
 * #9 — POST /api/open-file (safe convenience: open a touched file in $EDITOR)
 *
 * The endpoint only READS the filesystem (stat) and LAUNCHES an editor via an
 * injectable `spawnEditor` — it never writes git refs, sessions, or
 * checkpoints. The tests assert the RIGHT command WOULD be spawned (no real
 * editor launched) and that non-repo / traversal / missing paths are rejected.
 * ==========================================================================
 */
describe("POST /api/open-file (#9)", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;
  let spawns: string[][];

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-openfile-api-"));
    await Bun.spawn(["git", "init", "-q"], { cwd: repoDir }).exited;
    await Bun.write(join(repoDir, "touched.ts"), "// touched\n");
  });

  afterEach(() => {
    server?.stop();
    server = undefined;
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  function startWithSpy(): void {
    spawns = [];
    server = createServer({
      repoDir,
      port: 0,
      spawnEditor: (argv) => {
        spawns.push(argv);
      },
      editorEnv: { EDITOR: "myeditor -g" },
    });
  }

  test("launches the editor for a valid repo file and returns 200", async () => {
    startWithSpy();

    const res = await fetch(new URL("/api/open-file", server!.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "touched.ts" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    // The right command WOULD be invoked (no real editor spawned).
    expect(spawns.length).toBe(1);
    expect(spawns[0][0]).toBe("myeditor");
    expect(spawns[0][1]).toBe("-g");
    // The 3rd arg is the resolved absolute file path (repo root may be
    // canonicalized through symlinks, e.g. /var -> /private/var on macOS).
    expect(spawns[0][2]).toMatch(/\/touched\.ts$/);
    expect(spawns[0][2].startsWith("/")).toBe(true);
  });

  test("rejects a path traversal escape with 400 and does NOT spawn", async () => {
    startWithSpy();

    const res = await fetch(new URL("/api/open-file", server!.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../../../etc/passwd" }),
    });

    expect(res.status).toBe(400);
    expect(spawns.length).toBe(0);
  });

  test("rejects a missing file with 400 and does NOT spawn", async () => {
    startWithSpy();

    const res = await fetch(new URL("/api/open-file", server!.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "nope.ts" }),
    });

    expect(res.status).toBe(400);
    expect(spawns.length).toBe(0);
  });

  test("rejects a non-POST method with 405", async () => {
    startWithSpy();

    const res = await fetch(new URL("/api/open-file", server!.url), {
      method: "GET",
    });

    expect(res.status).toBe(405);
    expect(spawns.length).toBe(0);
  });

  test("does NOT create or write any git/entire state (no refs, sessions, checkpoints)", async () => {
    startWithSpy();

    // Snapshot the .git tree before, open a file, then compare after.
    const before = await Bun.spawn(
      ["git", "-C", repoDir, "rev-parse", "--all"],
      { stdout: "pipe" },
    );
    const beforeRefs = await new Response(before.stdout).text();

    await fetch(new URL("/api/open-file", server!.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "touched.ts" }),
    });

    const after = await Bun.spawn(
      ["git", "-C", repoDir, "rev-parse", "--all"],
      { stdout: "pipe" },
    );
    const afterRefs = await new Response(after.stdout).text();

    expect(afterRefs).toBe(beforeRefs);
    // No live-session dir was created by the open-file action.
    expect(existsSync(join(repoDir, ".git", "entire-sessions"))).toBe(false);
  });
});
