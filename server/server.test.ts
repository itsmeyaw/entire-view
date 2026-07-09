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
