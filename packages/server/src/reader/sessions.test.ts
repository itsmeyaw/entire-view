import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichLanesWithSessions,
  parseSessionMetadata,
  readSessions,
  readSessionTranscript,
} from "./sessions";
import type { Lane } from "@entire-view/lib";

/* ---------------------------------------------------------------------------
 * Pure metadata parser.
 * ------------------------------------------------------------------------- */

describe("parseSessionMetadata", () => {
  test("parses ids, agent/model/strategy, timestamps, token usage and files", () => {
    const raw = JSON.stringify({
      checkpoint_id: "90bb4c56307d",
      session_id: "b591971e-f20a-4d42-9916-f8de02d0f617",
      strategy: "manual-commit",
      created_at: "2026-07-09T20:29:37.684514Z",
      agent: "Claude Code",
      model: "us.anthropic.claude-opus-4-8[1m]",
      files_touched: ["CLAUDE.md", "README.md"],
      token_usage: {
        input_tokens: 41617,
        cache_creation_tokens: 364236,
        cache_read_tokens: 2588111,
        output_tokens: 49166,
        api_call_count: 44,
      },
    });
    const s = parseSessionMetadata(raw, "90bb4c56307d", 0);
    expect(s).toBeDefined();
    expect(s?.checkpointId).toBe("90bb4c56307d");
    expect(s?.index).toBe(0);
    expect(s?.sessionId).toBe("b591971e-f20a-4d42-9916-f8de02d0f617");
    expect(s?.agent).toBe("Claude Code");
    expect(s?.model).toBe("us.anthropic.claude-opus-4-8[1m]");
    expect(s?.strategy).toBe("manual-commit");
    expect(s?.createdAt).toBe("2026-07-09T20:29:37.684514Z");
    expect(s?.filesTouched).toEqual(["CLAUDE.md", "README.md"]);
    expect(s?.tokenUsage).toEqual({
      inputTokens: 41617,
      cacheCreationTokens: 364236,
      cacheReadTokens: 2588111,
      outputTokens: 49166,
      apiCallCount: 44,
    });
  });

  test("surfaces subagent token usage when present, tolerates absence", () => {
    const withSub = parseSessionMetadata(
      JSON.stringify({
        checkpoint_id: "90bb4c56307d",
        token_usage: {
          input_tokens: 1,
          cache_creation_tokens: 0,
          cache_read_tokens: 0,
          output_tokens: 2,
          api_call_count: 1,
          subagent_tokens: {
            input_tokens: 10,
            cache_creation_tokens: 0,
            cache_read_tokens: 0,
            output_tokens: 20,
            api_call_count: 3,
          },
        },
      }),
      "90bb4c56307d",
      0,
    );
    expect(withSub?.tokenUsage?.subagentTokens).toEqual({
      inputTokens: 10,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 20,
      apiCallCount: 3,
    });

    const noSub = parseSessionMetadata(
      JSON.stringify({ checkpoint_id: "x", token_usage: { input_tokens: 1 } }),
      "90bb4c56307d",
      0,
    );
    expect(noSub?.tokenUsage?.subagentTokens).toBeUndefined();
  });

  test("parses attribution (agent vs human share) when present", () => {
    const s = parseSessionMetadata(
      JSON.stringify({
        checkpoint_id: "90bb4c56307d",
        initial_attribution: {
          agent_lines: 5,
          human_added: 52,
          human_modified: 19,
          total_committed: 76,
          agent_percentage: 6.578947368421052,
        },
      }),
      "90bb4c56307d",
      0,
    );
    expect(s?.attribution).toBeDefined();
    expect(s?.attribution?.agentLines).toBe(5);
    expect(s?.attribution?.agentPercentage).toBeCloseTo(6.5789, 3);
    expect(s?.attribution?.totalLines).toBe(76);
  });

  test("tolerates absent attribution (#6 will parse deeper)", () => {
    const s = parseSessionMetadata(
      JSON.stringify({ checkpoint_id: "x" }),
      "90bb4c56307d",
      0,
    );
    expect(s?.attribution).toBeUndefined();
  });

  test("falls back to shard id when checkpoint_id missing; keeps the index", () => {
    const s = parseSessionMetadata("{}", "90bb4c56307d", 2);
    expect(s?.checkpointId).toBe("90bb4c56307d");
    expect(s?.index).toBe(2);
  });

  test("returns undefined on unparseable JSON (fail-soft)", () => {
    expect(parseSessionMetadata("{not json", "x", 0)).toBeUndefined();
  });
});

/* ---------------------------------------------------------------------------
 * Fixture-repo integration: readSessions + readSessionTranscript.
 * ------------------------------------------------------------------------- */

async function git(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${err}`);
  return out;
}

async function gitStdin(
  cwd: string,
  args: string[],
  input: string,
): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.write(input);
  await proc.stdin.end();
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${err}`);
  return out;
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
}

/** Write a path->content map onto entire/checkpoints/v1 via an isolated index. */
async function writeCheckpointsBranch(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  const indexFile = join(dir, ".git", "entire-view-sessions-test-index");
  await rm(indexFile, { force: true });
  for (const [path, content] of Object.entries(files)) {
    const blob = (
      await gitStdin(dir, ["hash-object", "-w", "--stdin"], content)
    ).trim();
    const proc = Bun.spawn(
      [
        "git",
        "update-index",
        "--add",
        "--cacheinfo",
        `100644,${blob},${path}`,
      ],
      { cwd: dir, env: { ...process.env, GIT_INDEX_FILE: indexFile }, stderr: "pipe" },
    );
    if ((await proc.exited) !== 0) {
      throw new Error(`update-index failed for ${path}`);
    }
  }
  const runIdx = async (args: string[]): Promise<string> => {
    const proc = Bun.spawn(["git", ...args], {
      cwd: dir,
      env: { ...process.env, GIT_INDEX_FILE: indexFile },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    if (code !== 0) throw new Error(`git ${args.join(" ")} failed`);
    return out;
  };
  const tree = (await runIdx(["write-tree"])).trim();
  const commit = (await runIdx(["commit-tree", tree, "-m", "checkpoints"])).trim();
  await git(dir, ["update-ref", "refs/heads/entire/checkpoints/v1", commit]);
  await rm(indexFile, { force: true });
}

const CP = "90bb4c56307d"; // shard 90/bb4c56307d

function rootMeta(sessionCount: number): string {
  const sessions = Array.from({ length: sessionCount }, (_, i) => ({
    metadata: `/90/bb4c56307d/${i}/metadata.json`,
    transcript: `/90/bb4c56307d/${i}/full.jsonl`,
  }));
  return JSON.stringify({ checkpoint_id: CP, strategy: "manual-commit", sessions });
}

function sessMeta(index: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    checkpoint_id: CP,
    session_id: `session-uuid-${index}`,
    strategy: "manual-commit",
    created_at: `2026-07-09T2${index}:00:00.000Z`,
    agent: "Claude Code",
    token_usage: {
      input_tokens: 100 * (index + 1),
      cache_creation_tokens: 0,
      cache_read_tokens: 0,
      output_tokens: 50,
      api_call_count: 2,
    },
    ...extra,
  });
}

describe("readSessions (fixture repo)", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-sessions-"));
    await initRepo(repo);
    await git(repo, ["commit", "--allow-empty", "-q", "-m", "init"]);

    // Two concurrent sessions on one checkpoint: shards 0/ and 1/.
    // Session 0: chunked full.jsonl (full.jsonl + full.jsonl.001).
    // Session 1: single transcript.jsonl with a compact_transcript_start offset
    //            and a full attribution block.
    const line = (type: string, text: string): string =>
      JSON.stringify({ v: 1, type, content: [{ id: "x", text }] });

    await writeCheckpointsBranch(repo, {
      "90/bb4c56307d/metadata.json": rootMeta(2),

      "90/bb4c56307d/0/metadata.json": sessMeta(0, {
        files_touched: ["a.ts", "b.ts"],
      }),
      // Chunked raw transcript: two files, reassembled in order.
      "90/bb4c56307d/0/full.jsonl": `${line("user", "chunk-0-line")}\n`,
      "90/bb4c56307d/0/full.jsonl.001": `${line("assistant", "chunk-1-line")}\n`,

      "90/bb4c56307d/1/metadata.json": sessMeta(1, {
        compact_transcript_start: 2,
        initial_attribution: {
          agent_lines: 5,
          human_added: 52,
          total_committed: 76,
          agent_percentage: 6.5,
        },
      }),
      // Compact transcript present; offset 2 drops the first two lines.
      "90/bb4c56307d/1/transcript.jsonl": [
        line("user", "OLD-1"),
        line("user", "OLD-2"),
        line("user", "KEEP-ME"),
      ].join("\n"),
      "90/bb4c56307d/1/full.jsonl": line("user", "raw-fallback"),
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("lists concurrent sessions as distinct items in index order", async () => {
    const { sessions, warnings } = await readSessions(repo, CP);
    expect(warnings).toEqual([]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].index).toBe(0);
    expect(sessions[1].index).toBe(1);
    expect(sessions[0].sessionId).toBe("session-uuid-0");
    expect(sessions[1].sessionId).toBe("session-uuid-1");
    // full token breakdown parsed
    expect(sessions[0].tokenUsage?.inputTokens).toBe(100);
    expect(sessions[1].tokenUsage?.inputTokens).toBe(200);
    // files + attribution surfaced where present
    expect(sessions[0].filesTouched).toEqual(["a.ts", "b.ts"]);
    expect(sessions[1].attribution?.agentPercentage).toBe(6.5);
  });

  test("reassembles a chunked full.jsonl into one transcript", async () => {
    const t = await readSessionTranscript(repo, CP, 0);
    expect(t.warnings).toEqual([]);
    const texts = t.items.map((i) =>
      i.kind === "user" || i.kind === "assistant" ? i.text : i.kind,
    );
    expect(texts).toEqual(["chunk-0-line", "chunk-1-line"]);
    // the transcript carries the session metadata summary too.
    expect(t.session.index).toBe(0);
    expect(t.session.sessionId).toBe("session-uuid-0");
  });

  test("honors compact_transcript_start when reading the compact transcript", async () => {
    const t = await readSessionTranscript(repo, CP, 1);
    // offset 2 => only KEEP-ME remains.
    expect(t.items).toHaveLength(1);
    expect(t.items[0]).toMatchObject({ kind: "user", text: "KEEP-ME" });
  });

  test("fail-soft when a session shard/transcript is missing", async () => {
    const t = await readSessionTranscript(repo, CP, 99);
    // no such shard: empty transcript + a warning, never throws.
    expect(t.items).toEqual([]);
    expect(t.warnings.length).toBeGreaterThan(0);
  });

  test("fail-soft when the checkpoint shard has no sessions at all", async () => {
    const { sessions, warnings } = await readSessions(repo, "aaaaaaaaaaaa");
    expect(sessions).toEqual([]);
    expect(warnings.length).toBeGreaterThan(0);
  });

  test("enrichLanesWithSessions attaches sessions to lanes that have a latest checkpoint", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: CP, shortId: CP },
      },
      // no checkpoint: left untouched (no sessions attached).
      { branch: "main", hasEntireData: false, status: "idle" },
    ];
    const warnings = await enrichLanesWithSessions(repo, lanes);
    expect(warnings).toEqual([]);
    const enriched = lanes.find((l) => l.branch === "feature/x");
    expect(enriched?.sessions).toHaveLength(2);
    expect(enriched?.sessions?.[0].index).toBe(0);
    expect(lanes.find((l) => l.branch === "main")?.sessions).toBeUndefined();
  });
});

/* ---------------------------------------------------------------------------
 * A branch that references MULTIPLE checkpoints: the lane roster must surface
 * sessions from ALL of them, not just the latest.
 * ------------------------------------------------------------------------- */

const CP_A = "90bb4c56307d"; // shard 90/bb4c56307d, older
const CP_B = "e18839edd23a"; // shard e1/8839edd23a, newer

function multiSessMeta(checkpointId: string, index: number): string {
  return JSON.stringify({
    checkpoint_id: checkpointId,
    session_id: `${checkpointId}-uuid-${index}`,
    strategy: "manual-commit",
    created_at: `2026-07-09T2${index}:00:00.000Z`,
    agent: "Claude Code",
  });
}

describe("enrichLanesWithSessions across multiple checkpoints (fixture repo)", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-multi-cp-"));
    await initRepo(repo);

    // Checkpoints branch: CP_A has two sessions, CP_B has one.
    await writeCheckpointsBranch(repo, {
      "90/bb4c56307d/metadata.json": JSON.stringify({
        checkpoint_id: CP_A,
        strategy: "manual-commit",
        sessions: [{ metadata: "0" }, { metadata: "1" }],
      }),
      "90/bb4c56307d/0/metadata.json": multiSessMeta(CP_A, 0),
      "90/bb4c56307d/1/metadata.json": multiSessMeta(CP_A, 1),
      "e1/8839edd23a/metadata.json": JSON.stringify({
        checkpoint_id: CP_B,
        strategy: "manual-commit",
        sessions: [{ metadata: "0" }],
      }),
      "e1/8839edd23a/0/metadata.json": multiSessMeta(CP_B, 0),
    });

    // User commits on main linking to each checkpoint (CP_B newest).
    await git(repo, [
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      `work A\n\nEntire-Checkpoint: ${CP_A}`,
    ]);
    await git(repo, [
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      `work B\n\nEntire-Checkpoint: ${CP_B}`,
    ]);
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("surfaces sessions from every checkpoint the branch references", async () => {
    const lanes: Lane[] = [
      {
        branch: "main",
        hasEntireData: true,
        status: "committed",
        // The lane's latest checkpoint is CP_B; older CP_A must still surface.
        latestCheckpoint: { id: CP_B, shortId: CP_B },
      },
    ];
    const warnings = await enrichLanesWithSessions(repo, lanes);
    expect(warnings).toEqual([]);

    const lane = lanes[0];
    expect(lane.sessions).toHaveLength(3);

    // Both checkpoints represented, each session addressable by (id, index).
    const pairs = (lane.sessions ?? []).map(
      (s) => `${s.checkpointId}:${s.index}`,
    );
    expect(pairs).toContain(`${CP_A}:0`);
    expect(pairs).toContain(`${CP_A}:1`);
    expect(pairs).toContain(`${CP_B}:0`);
  });
});
