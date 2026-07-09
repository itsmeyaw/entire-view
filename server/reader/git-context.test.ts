import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichLanesWithAttribution,
  parseAttribution,
  parseFileDiffs,
  readLandingCommit,
} from "./git-context";
import type { Lane } from "@/shared/snapshot";

/* ---------------------------------------------------------------------------
 * parseAttribution — pure trailer-value parser.
 * ------------------------------------------------------------------------- */

describe("parseAttribution", () => {
  test('parses the canonical "<pct>% agent (<agent>/<total> lines)" grammar', () => {
    const a = parseAttribution("73% agent (146/200 lines)");
    expect(a.agentPercentage).toBe(73);
    expect(a.agentLines).toBe(146);
    expect(a.totalLines).toBe(200);
    // humanLines derived: total - agent.
    expect(a.humanLines).toBe(54);
  });

  test("tolerates a fractional percentage and extra whitespace", () => {
    const a = parseAttribution("  6.5%   agent  ( 5 / 76 lines ) ");
    expect(a.agentPercentage).toBeCloseTo(6.5, 5);
    expect(a.agentLines).toBe(5);
    expect(a.totalLines).toBe(76);
    expect(a.humanLines).toBe(71);
  });

  test("parses a bare percentage when the line counts are absent", () => {
    const a = parseAttribution("42% agent");
    expect(a.agentPercentage).toBe(42);
    expect(a.agentLines).toBeUndefined();
    expect(a.totalLines).toBeUndefined();
    expect(a.humanLines).toBeUndefined();
  });

  test("parses line counts when the percentage is absent, deriving nothing it cannot", () => {
    const a = parseAttribution("agent (10/40 lines)");
    expect(a.agentLines).toBe(10);
    expect(a.totalLines).toBe(40);
    expect(a.humanLines).toBe(30);
    expect(a.agentPercentage).toBeUndefined();
  });

  test("fail-soft on an unrecognized value: fields undefined, never throws", () => {
    const a = parseAttribution("some future format we do not know");
    expect(a.agentPercentage).toBeUndefined();
    expect(a.agentLines).toBeUndefined();
    expect(a.totalLines).toBeUndefined();
    expect(a.humanLines).toBeUndefined();
  });
});

/* ---------------------------------------------------------------------------
 * parseFileDiffs — pure `git show`/`git diff` unified-diff parser.
 * ------------------------------------------------------------------------- */

describe("parseFileDiffs", () => {
  test("parses a modified file into hunks with classified added/removed/context lines", () => {
    const raw = [
      "diff --git a/src/foo.ts b/src/foo.ts",
      "index 1111111..2222222 100644",
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -1,3 +1,4 @@ function foo() {",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " return a;",
      "",
    ].join("\n");

    const files = parseFileDiffs(raw);
    expect(files).toHaveLength(1);
    const f = files[0];
    expect(f.path).toBe("src/foo.ts");
    expect(f.status).toBe("modified");
    expect(f.addedLines).toBe(2);
    expect(f.removedLines).toBe(1);
    expect(f.hunks).toHaveLength(1);
    expect(f.hunks[0].header).toContain("@@ -1,3 +1,4 @@");
    expect(f.hunks[0].lines).toEqual([
      { kind: "context", content: "const a = 1;" },
      { kind: "removed", content: "const b = 2;" },
      { kind: "added", content: "const b = 3;" },
      { kind: "added", content: "const c = 4;" },
      { kind: "context", content: "return a;" },
    ]);
  });

  test("classifies an added file and a deleted file across multiple diffs", () => {
    const raw = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "index 0000000..3333333",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+hello",
      "+world",
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "index 4444444..0000000",
      "--- a/gone.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-obsolete",
      "",
    ].join("\n");

    const files = parseFileDiffs(raw);
    expect(files).toHaveLength(2);
    expect(files[0].path).toBe("new.txt");
    expect(files[0].status).toBe("added");
    expect(files[0].addedLines).toBe(2);
    expect(files[1].path).toBe("gone.txt");
    expect(files[1].status).toBe("deleted");
    expect(files[1].removedLines).toBe(1);
  });

  test("flags a binary file with no textual hunks", () => {
    const raw = [
      "diff --git a/img.png b/img.png",
      "index 5555555..6666666 100644",
      "Binary files a/img.png and b/img.png differ",
      "",
    ].join("\n");
    const files = parseFileDiffs(raw);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("img.png");
    expect(files[0].binary).toBe(true);
    expect(files[0].hunks).toEqual([]);
  });

  test("returns [] for empty input (fail-soft)", () => {
    expect(parseFileDiffs("")).toEqual([]);
  });
});

/* ---------------------------------------------------------------------------
 * readLandingCommit — fixture-repo integration.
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

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
}

const CP = "90bb4c56307d";

describe("readLandingCommit (fixture repo)", () => {
  let repo: string;
  let landingSha: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-gitctx-"));
    await initRepo(repo);

    // Base commit on main.
    await writeFile(join(repo, "keep.txt"), "base\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-q", "-m", "base"]);

    // Feature branch with the landing commit carrying Entire-* trailers.
    await git(repo, ["checkout", "-q", "-b", "feature/x"]);
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, "src", "foo.ts"), "const a = 1;\nconst b = 3;\n");
    await writeFile(join(repo, "added.txt"), "brand new\n");
    await git(repo, ["add", "."]);
    const msg = [
      "feat: land the work",
      "",
      "Body text.",
      "",
      `Entire-Checkpoint: ${CP}`,
      "Entire-Session: b591971e-f20a-4d42-9916-f8de02d0f617",
      "Entire-Strategy: manual-commit",
      "Entire-Agent: Claude Code",
      "Entire-Attribution: 73% agent (146/200 lines)",
    ].join("\n");
    await git(repo, ["commit", "-q", "-m", msg]);
    landingSha = (await git(repo, ["rev-parse", "HEAD"])).trim();

    // A later, unrelated commit so the landing commit is not simply HEAD.
    await writeFile(join(repo, "src", "foo.ts"), "const a = 1;\nconst b = 3;\nconst d = 5;\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-q", "-m", "chore: more work (no trailer)"]);
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("resolves the landing commit by matching Entire-Checkpoint trailer", async () => {
    const lc = await readLandingCommit(repo, CP);
    expect(lc).toBeDefined();
    expect(lc?.checkpointId).toBe(CP);
    expect(lc?.sha).toBe(landingSha);
    expect(lc?.subject).toBe("feat: land the work");
    expect(lc?.shortSha.length).toBeGreaterThan(0);
    expect(lc?.author).toBe("Test");
    expect(lc?.committedAt).toBeDefined();
  });

  test("parses all Entire-* trailers and the attribution", async () => {
    const lc = await readLandingCommit(repo, CP);
    expect(lc?.trailers.checkpoint).toBe(CP);
    expect(lc?.trailers.session).toBe("b591971e-f20a-4d42-9916-f8de02d0f617");
    expect(lc?.trailers.strategy).toBe("manual-commit");
    expect(lc?.trailers.agent).toBe("Claude Code");
    expect(lc?.trailers.attribution).toBe("73% agent (146/200 lines)");
    expect(lc?.attribution?.agentPercentage).toBe(73);
    expect(lc?.attribution?.agentLines).toBe(146);
    expect(lc?.attribution?.totalLines).toBe(200);
    expect(lc?.attribution?.humanLines).toBe(54);
  });

  test("includes the touched-file diffs scoped to the landing commit", async () => {
    const lc = await readLandingCommit(repo, CP);
    expect(lc?.files).toBeDefined();
    const paths = lc?.files.map((f) => f.path).sort();
    expect(paths).toEqual(["added.txt", "src/foo.ts"]);
    // src/foo.ts changed a line at the landing commit only — later commit's
    // change (const d = 5) must NOT appear in the landing-commit diff.
    const foo = lc?.files.find((f) => f.path === "src/foo.ts");
    expect(foo?.status).toBe("added");
    const addedFile = lc?.files.find((f) => f.path === "added.txt");
    expect(addedFile?.status).toBe("added");
    const allAdded = lc?.files.flatMap((f) =>
      f.hunks.flatMap((h) => h.lines.filter((l) => l.kind === "added").map((l) => l.content)),
    );
    expect(allAdded).not.toContain("const d = 5;");
  });

  test("computes the base->HEAD relation for the branch", async () => {
    const lc = await readLandingCommit(repo, CP);
    expect(lc?.base).toBe("main");
    // feature/x is 2 commits ahead of main (landing + the later commit).
    expect(lc?.commitsAhead).toBe(2);
  });

  test("returns undefined for a checkpoint with no landing commit (fail-soft)", async () => {
    const lc = await readLandingCommit(repo, "ffffffffffff");
    expect(lc).toBeUndefined();
  });

  test("enrichLanesWithAttribution populates the lane's attribution from its latest checkpoint's landing commit", async () => {
    const lanes: Lane[] = [
      {
        branch: "feature/x",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: CP, shortId: CP },
      },
      // No checkpoint: left untouched.
      { branch: "main", hasEntireData: false, status: "idle" },
    ];
    const warnings = await enrichLanesWithAttribution(repo, lanes);
    expect(warnings).toEqual([]);
    const enriched = lanes.find((l) => l.branch === "feature/x");
    expect(enriched?.attribution?.agentPercentage).toBe(73);
    expect(enriched?.attribution?.agentLines).toBe(146);
    expect(enriched?.attribution?.totalLines).toBe(200);
    expect(lanes.find((l) => l.branch === "main")?.attribution).toBeUndefined();
  });

  test("enrichLanesWithAttribution is fail-soft when a lane's checkpoint has no landing commit", async () => {
    const lanes: Lane[] = [
      {
        branch: "orphan",
        hasEntireData: true,
        status: "committed",
        latestCheckpoint: { id: "ffffffffffff", shortId: "ffffffffffff" },
      },
    ];
    const warnings = await enrichLanesWithAttribution(repo, lanes);
    expect(warnings).toEqual([]);
    expect(lanes[0].attribution).toBeUndefined();
  });
});
