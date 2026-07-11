import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type EntireViewServer } from "./server";
import { appRouter } from "./router";
import type { Context } from "./trpc";
import { SNAPSHOT_SCHEMA_VERSION } from "@entire-view/lib";

async function initGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "entire-view-server-"));
  const proc = Bun.spawn(["git", "init", "-q"], { cwd: dir });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`git init failed with code ${code}`);
  return dir;
}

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

/**
 * Build a tRPC context for `createCaller`. `spawnEditor`/`editorEnv` default to
 * a no-op spy + empty env; tests that exercise `openFile` pass their own so they
 * can assert the exact argv that WOULD be launched.
 */
function makeCaller(
  repoDir: string,
  overrides: Partial<Context> = {},
): ReturnType<typeof appRouter.createCaller> {
  return appRouter.createCaller({
    repoDir,
    spawnEditor: () => {},
    editorEnv: {},
    ...overrides,
  });
}

/* ==========================================================================
 * snapshot query (was `GET /api/snapshot`)
 * ========================================================================== */
describe("appRouter.snapshot", () => {
  let repoDir: string;

  beforeAll(async () => {
    repoDir = await initGitRepo();
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("returns a valid domain snapshot", async () => {
    const caller = makeCaller(repoDir);
    const snapshot = await caller.snapshot();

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
});

/* ==========================================================================
 * branch query (was `GET /api/branch/:branch`, slash URL-encoded)
 * ========================================================================== */
describe("appRouter.branch", () => {
  let repoDir: string;

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-branch-api-"));
    await git(repoDir, ["init", "-q", "-b", "main"]);
    await git(repoDir, ["config", "user.email", "t@example.com"]);
    await git(repoDir, ["config", "user.name", "Test"]);
    await git(repoDir, ["config", "commit.gpgsign", "false"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "init"]);
    // A branch with a slash in its name; tRPC passes the string directly so
    // there's no URL-encoding to exercise anymore.
    await git(repoDir, ["checkout", "-q", "-b", "feature/api-branch"]);
    await git(repoDir, ["commit", "--allow-empty", "-q", "-m", "work"]);
    await git(repoDir, ["checkout", "-q", "main"]);
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("returns branch detail for a selected branch (slash in name)", async () => {
    const caller = makeCaller(repoDir);
    const detail = await caller.branch({ branch: "feature/api-branch" });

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

/* ==========================================================================
 * session query (was `GET /api/session/:checkpointId/:index`, #5)
 * ========================================================================== */
describe("appRouter.session (#5)", () => {
  test("returns a session transcript for a real committed checkpoint", async () => {
    // The entire-view repo itself carries real committed session data; serve it.
    const repoDir = join(import.meta.dir, "..");
    const caller = makeCaller(repoDir);

    // Discover a real (checkpointId, index) from the snapshot.
    const snapshot = await caller.snapshot();
    const lane = snapshot.lanes.find(
      (l) => Array.isArray(l.sessions) && l.sessions.length > 0,
    );
    expect(lane).toBeDefined();
    const session = lane!.sessions[0];

    const transcript = await caller.session({
      checkpointId: session.checkpointId,
      index: session.index,
    });
    expect(transcript.session.checkpointId).toBe(session.checkpointId);
    expect(transcript.session.index).toBe(session.index);
    expect(Array.isArray(transcript.items)).toBe(true);
    expect(Array.isArray(transcript.warnings)).toBe(true);
  });

  test("rejects an invalid (non-integer / negative) session index", async () => {
    const repoDir = join(import.meta.dir, "..");
    const caller = makeCaller(repoDir);

    // Zod validates the input: `index` must be a nonnegative integer. This was
    // HTTP-layer 400 validation before; now the procedure rejects.
    await expect(
      caller.session({ checkpointId: "4c79817c4e8d", index: -1 }),
    ).rejects.toThrow();
    await expect(
      // Cast through `as any` to slip a non-integer past the static types and
      // exercise the runtime zod check.
      caller.session({ checkpointId: "4c79817c4e8d", index: 1.5 as unknown as number }),
    ).rejects.toThrow();
  });

  test("returns a fail-soft empty transcript for an unknown checkpoint", async () => {
    const repoDir = join(import.meta.dir, "..");
    const caller = makeCaller(repoDir);

    // The reader never throws; it returns an empty transcript + warnings.
    const transcript = await caller.session({
      checkpointId: "ffffffffffff",
      index: 0,
    });
    expect(transcript.items).toEqual([]);
    expect(transcript.warnings.length).toBeGreaterThan(0);
  });
});

/* ==========================================================================
 * landingCommit query (was `GET /api/commit/:checkpointId`, #6)
 * ========================================================================== */
describe("appRouter.landingCommit (#6)", () => {
  let repoDir: string;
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

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("returns the landing commit with trailers, attribution, and diffs", async () => {
    const caller = makeCaller(repoDir);
    const lc = await caller.landingCommit({ checkpointId: CP });
    expect(lc).not.toBeNull();
    expect(lc!.checkpointId).toBe(CP);
    expect(lc!.subject).toBe("feat: landing");
    expect(lc!.trailers.checkpoint).toBe(CP);
    expect(lc!.trailers.strategy).toBe("manual-commit");
    expect(lc!.attribution.agentPercentage).toBe(73);
    expect(Array.isArray(lc!.files)).toBe(true);
    expect(lc!.files.some((f) => f.path === "a.txt")).toBe(true);
    expect(lc!.base).toBe("main");
  });

  test("resolves to null for a checkpoint with no landing commit (fail-soft)", async () => {
    const caller = makeCaller(repoDir);
    const lc = await caller.landingCommit({ checkpointId: "ffffffffffff" });
    expect(lc).toBeNull();
  });
});

/* ==========================================================================
 * #9 — openFile mutation (safe convenience: open a touched file in $EDITOR)
 *
 * The procedure only READS the filesystem (stat) and LAUNCHES an editor via an
 * injectable `spawnEditor` — it never writes git refs, sessions, or
 * checkpoints. The tests assert the RIGHT command WOULD be spawned (no real
 * editor launched) and that traversal / missing paths are rejected.
 * ========================================================================== */
describe("appRouter.openFile (#9)", () => {
  let repoDir: string;

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "entire-view-openfile-api-"));
    await Bun.spawn(["git", "init", "-q"], { cwd: repoDir }).exited;
    await Bun.write(join(repoDir, "touched.ts"), "// touched\n");
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  function callerWithSpy(): {
    caller: ReturnType<typeof appRouter.createCaller>;
    spawns: string[][];
  } {
    const spawns: string[][] = [];
    const caller = makeCaller(repoDir, {
      spawnEditor: (argv) => {
        spawns.push(argv);
      },
      editorEnv: { EDITOR: "myeditor -g" },
    });
    return { caller, spawns };
  }

  test("launches the editor for a valid repo file and returns the path", async () => {
    const { caller, spawns } = callerWithSpy();

    const result = await caller.openFile({ path: "touched.ts" });

    // The right command WOULD be invoked (no real editor spawned).
    expect(spawns.length).toBe(1);
    expect(spawns[0][0]).toBe("myeditor");
    expect(spawns[0][1]).toBe("-g");
    // The 3rd arg is the resolved absolute file path (repo root may be
    // canonicalized through symlinks, e.g. /var -> /private/var on macOS).
    expect(spawns[0][2]).toMatch(/\/touched\.ts$/);
    expect(spawns[0][2].startsWith("/")).toBe(true);
    // The returned payload echoes the resolved path.
    expect(result.path).toMatch(/\/touched\.ts$/);
  });

  test("rejects a path traversal escape and does NOT spawn", async () => {
    const { caller, spawns } = callerWithSpy();

    await expect(
      caller.openFile({ path: "../../../etc/passwd" }),
    ).rejects.toThrow();
    expect(spawns.length).toBe(0);
  });

  test("rejects a missing file and does NOT spawn", async () => {
    const { caller, spawns } = callerWithSpy();

    await expect(caller.openFile({ path: "nope.ts" })).rejects.toThrow();
    expect(spawns.length).toBe(0);
  });

  test("does NOT create or write any git/entire state (no refs, sessions, checkpoints)", async () => {
    const { caller } = callerWithSpy();

    // Snapshot the .git tree before, open a file, then compare after.
    const before = await Bun.spawn(
      ["git", "-C", repoDir, "rev-parse", "--all"],
      { stdout: "pipe" },
    );
    const beforeRefs = await new Response(before.stdout).text();

    await caller.openFile({ path: "touched.ts" });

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

/* ==========================================================================
 * HTTP smoke test — the ONE end-to-end test that boots the real Bun server.
 *
 * Its job is narrow: prove the tRPC adapter is mounted at `/trpc` and that the
 * SPA is served statically. All data-procedure behaviour is covered above via
 * createCaller (no HTTP), so this stays minimal.
 * ========================================================================== */
describe("createServer (HTTP smoke)", () => {
  let repoDir: string;
  let server: EntireViewServer | undefined;
  // The frontend package's Vite template `index.html` (with `<div id="root">`).
  // Passed explicitly so static serving is deterministic regardless of whether
  // the package's `index.html` is resolvable via package `exports`.
  const webRoot = join(import.meta.dir, "..", "..", "frontend");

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

  test("mounts tRPC at /trpc and serves the SPA at the root", async () => {
    server = createServer({ repoDir, port: 0, webRoot });

    // Drive the server's own request handler (`raw.fetch`) rather than the
    // global `fetch`: this exercises the real adapter + static serving without
    // a network round-trip, so the test is immune to a happy-dom `fetch`/
    // `Response` swap registered by frontend tests sharing this process.
    const rootRes = await server.raw.fetch(new Request(server.url));
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toContain("text/html");
    const body = await rootRes.text();
    expect(body).toContain('<div id="root">');

    // tRPC adapter is mounted: the `snapshot` query answers over HTTP.
    const trpcRes = await server.raw.fetch(
      new Request(new URL("/trpc/snapshot", server.url)),
    );
    expect(trpcRes.status).toBe(200);
    const payload = await trpcRes.json();
    // tRPC wraps a query result under result.data (non-batched shape).
    expect(payload.result.data.schemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
  });
});
