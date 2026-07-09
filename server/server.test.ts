import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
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
