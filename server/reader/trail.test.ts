import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrail } from "./trail";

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
  await git(dir, ["commit", "--allow-empty", "-q", "-m", "init"]);
}

/** Write files into the `entire/checkpoints/v1` branch tree. */
async function writeCheckpointsBranch(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  const indexFile = join(dir, ".git", "entire-view-trail-test-index");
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
    await gitWithIndex(dir, indexFile, ["commit-tree", tree, "-m", "cp"])
  ).trim();
  await git(dir, ["update-ref", "refs/heads/entire/checkpoints/v1", commitSha]);
  await rm(indexFile, { force: true });
}

describe("readTrail — branch WITH a trail", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-trail-with-"));
    await initRepo(repo);
    await writeCheckpointsBranch(repo, {
      "trails/feature/work.json": JSON.stringify({
        branch: "feature/work",
        title: "Add the widget",
        summary: "This trail adds a widget and wires it up.",
        status: "open",
        risk: "medium",
        review_findings: [
          {
            title: "Possible nil dereference",
            body: "`widget` may be undefined at line 12.",
            severity: "high",
            confidence: 0.8,
            file_path: "src/widget.ts",
          },
          {
            body: "Consider adding a test for the empty case.",
            severity: "low",
          },
        ],
        security_notes: [
          "No secrets detected in the diff.",
          "Input is validated at the API boundary.",
        ],
      }),
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("parses the trail summary, title, status, and risk", async () => {
    const trail = await readTrail(repo, "feature/work");
    expect(trail).toBeDefined();
    expect(trail?.summary).toBe("This trail adds a widget and wires it up.");
    expect(trail?.title).toBe("Add the widget");
    expect(trail?.status).toBe("open");
    expect(trail?.risk).toBe("medium");
  });

  test("parses the review findings", async () => {
    const trail = await readTrail(repo, "feature/work");
    expect(trail?.reviewFindings?.length).toBe(2);
    const first = trail?.reviewFindings?.[0];
    expect(first?.title).toBe("Possible nil dereference");
    expect(first?.severity).toBe("high");
    expect(first?.filePath).toBe("src/widget.ts");
  });

  test("parses the security notes", async () => {
    const trail = await readTrail(repo, "feature/work");
    expect(trail?.securityNotes).toEqual([
      "No secrets detected in the diff.",
      "Input is validated at the API boundary.",
    ]);
  });
});

describe("readTrail — branch WITHOUT a trail", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-trail-none-"));
    await initRepo(repo);
    // No checkpoints branch, no trail files at all.
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("returns undefined and does not warn (absent is the common case)", async () => {
    const warnings: string[] = [];
    const trail = await readTrail(repo, "feature/work", (m) =>
      warnings.push(m),
    );
    expect(trail).toBeUndefined();
    expect(warnings).toEqual([]);
  });
});

describe("readTrail — fail-soft on unfamiliar shapes", () => {
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "entire-view-trail-soft-"));
    await initRepo(repo);
    await writeCheckpointsBranch(repo, {
      "trails/broken.json": "{ not valid json",
      "trails/alien.json": JSON.stringify({ totally: "unrelated", n: 1 }),
    });
  });

  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  test("returns undefined + warning when the trail JSON is unparseable", async () => {
    const warnings: string[] = [];
    const trail = await readTrail(repo, "broken", (m) => warnings.push(m));
    expect(trail).toBeUndefined();
    expect(warnings.length).toBeGreaterThan(0);
  });

  test("returns undefined + warning when no trail fields are recognized", async () => {
    const warnings: string[] = [];
    const trail = await readTrail(repo, "alien", (m) => warnings.push(m));
    expect(trail).toBeUndefined();
    expect(warnings.length).toBeGreaterThan(0);
  });
});
