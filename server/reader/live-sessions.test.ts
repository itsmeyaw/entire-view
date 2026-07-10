import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichLanesWithLiveSessions,
  readLiveSessions,
} from "./live-sessions";
import type { Lane } from "@/shared/snapshot";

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

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "-q", "-b", "main"]);
}

/** Absolute path to the repo's `.git/entire-sessions` directory. */
function sessionsDir(dir: string): string {
  return join(dir, ".git", "entire-sessions");
}

/** Write a `<uuid>.json` session-state file under `.git/entire-sessions`. */
async function writeSession(
  dir: string,
  id: string,
  body: unknown,
): Promise<void> {
  const dest = sessionsDir(dir);
  await mkdir(dest, { recursive: true });
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  await writeFile(join(dest, `${id}.json`), raw);
}

describe("readLiveSessions", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "entire-view-live-"));
    await initRepo(dir);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("returns no live sessions and no warnings when the dir is absent", async () => {
    const { live, warnings } = await readLiveSessions(dir);
    expect(live).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("reads a live session's core progress fields from a .json file", async () => {
    await writeSession(dir, "8233ca7f-fef6-4190-a5ab-4dd91205959f", {
      session_id: "8233ca7f-fef6-4190-a5ab-4dd91205959f",
      base_commit: "c13db062c0bbb71771434543adb95071db438c2a",
      worktree_path: "/tmp/wt",
      branch: "feature/x",
      started_at: "2026-07-10T00:26:34.965678+02:00",
      phase: "active",
      turn_id: "beb830281cfa",
      last_interaction_time: "2026-07-10T00:26:48.561232+02:00",
      checkpoint_count: 1,
      agent_type: "Claude Code",
      last_prompt: "do the thing",
      files_touched: ["src/a.ts", "src/b.ts"],
      token_usage: {
        input_tokens: 10,
        cache_creation_tokens: 0,
        cache_read_tokens: 0,
        output_tokens: 20,
        api_call_count: 3,
      },
    });

    const { live, warnings } = await readLiveSessions(dir);

    expect(warnings).toEqual([]);
    expect(live).toHaveLength(1);
    const s = live[0];
    expect(s.sessionId).toBe("8233ca7f-fef6-4190-a5ab-4dd91205959f");
    expect(s.branch).toBe("feature/x");
    expect(s.phase).toBe("active");
    expect(s.turnId).toBe("beb830281cfa");
    expect(s.lastPrompt).toBe("do the thing");
    expect(s.lastInteractionTime).toBe("2026-07-10T00:26:48.561232+02:00");
    expect(s.startedAt).toBe("2026-07-10T00:26:34.965678+02:00");
    expect(s.agentType).toBe("Claude Code");
    expect(s.worktreePath).toBe("/tmp/wt");
    expect(s.filesTouched).toEqual(["src/a.ts", "src/b.ts"]);
    expect(s.tokenUsage?.inputTokens).toBe(10);
  });

  test("ignores sibling non-.json files (.agent/.model/.banner/.trail-scope.json)", async () => {
    const dest = sessionsDir(dir);
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, "id.agent"), "Claude Code");
    await writeFile(join(dest, "id.model"), "opus");
    await writeFile(join(dest, "id.banner"), "");
    await writeFile(
      join(dest, "id.trail-scope.json"),
      JSON.stringify({ forge: "gh" }),
    );
    await writeSession(dir, "real", {
      session_id: "real",
      branch: "main",
      phase: "active",
    });

    const { live } = await readLiveSessions(dir);
    // Only the real session-state .json is a live session; trail-scope.json is
    // a sibling, not a session state file, and is skipped.
    expect(live).toHaveLength(1);
    expect(live[0].sessionId).toBe("real");
  });

  test("tolerates a partial/mid-write JSON file: skips it and warns, others still read", async () => {
    // A truncated file mid-write — invalid JSON.
    await writeSession(dir, "partial", '{"session_id": "partial", "pha');
    await writeSession(dir, "good", {
      session_id: "good",
      branch: "main",
      phase: "active",
    });

    const { live, warnings } = await readLiveSessions(dir);

    expect(live).toHaveLength(1);
    expect(live[0].sessionId).toBe("good");
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.some((w) => w.includes("partial"))).toBe(true);
  });

  test("excludes ended sessions (a finished session is not in-flight)", async () => {
    // An ended session's state file lingers in `.git/entire-sessions/` after
    // the session finishes. It is NOT in-flight, so it must not surface as a
    // live session (which would otherwise resurrect a merged/deleted branch as
    // a phantom "live" lane, or inflate a live branch's session count).
    await writeSession(dir, "ended-1", {
      session_id: "ended-1",
      branch: "worktree-ui-polish",
      phase: "ended",
      ended_at: "2026-07-10T05:46:20.952007+02:00",
    });
    await writeSession(dir, "active-1", {
      session_id: "active-1",
      branch: "main",
      phase: "active",
    });

    const { live, warnings } = await readLiveSessions(dir);

    expect(warnings).toEqual([]);
    expect(live).toHaveLength(1);
    expect(live[0].sessionId).toBe("active-1");
  });

  test("falls back to the file's uuid for sessionId when the field is absent", async () => {
    await writeSession(dir, "11111111-2222-3333-4444-555555555555", {
      branch: "main",
      phase: "idle",
    });
    const { live } = await readLiveSessions(dir);
    expect(live).toHaveLength(1);
    expect(live[0].sessionId).toBe("11111111-2222-3333-4444-555555555555");
  });
});

describe("enrichLanesWithLiveSessions", () => {
  function baseLanes(): Lane[] {
    return [
      { branch: "feature/x", hasEntireData: true, status: "committed" },
      { branch: "main", hasEntireData: false, status: "idle" },
    ];
  }

  test("promotes a lane to live and attaches its live sessions by branch", () => {
    const lanes = baseLanes();
    const warnings = enrichLanesWithLiveSessions(lanes, [
      {
        sessionId: "s1",
        branch: "feature/x",
        phase: "active",
        turnId: "t1",
      },
    ]);

    const fx = lanes.find((l) => l.branch === "feature/x");
    expect(fx?.status).toBe("live");
    expect(fx?.liveSessions).toHaveLength(1);
    expect(fx?.liveSessions?.[0].turnId).toBe("t1");
    // Unmatched lane is untouched.
    expect(lanes.find((l) => l.branch === "main")?.status).toBe("idle");
    expect(warnings).toEqual([]);
  });

  test("creates a synthetic live lane when no existing lane matches the branch", () => {
    const lanes = baseLanes();
    enrichLanesWithLiveSessions(lanes, [
      { sessionId: "s2", branch: "feature/new", phase: "active" },
    ]);

    const created = lanes.find((l) => l.branch === "feature/new");
    expect(created).toBeDefined();
    expect(created?.status).toBe("live");
    expect(created?.liveSessions?.[0].sessionId).toBe("s2");
  });

  test("warns and skips a live session that has no branch to attach to", () => {
    const lanes = baseLanes();
    const warnings = enrichLanesWithLiveSessions(lanes, [
      { sessionId: "s3", phase: "active" },
    ]);
    expect(warnings.length).toBeGreaterThan(0);
    // No lane flipped to live.
    expect(lanes.every((l) => l.status !== "live")).toBe(true);
  });
});
