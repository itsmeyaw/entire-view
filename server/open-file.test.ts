import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEditorCommand, resolveRepoFile } from "./open-file";

describe("buildEditorCommand", () => {
  test("prefers $VISUAL over $EDITOR", () => {
    expect(buildEditorCommand({ VISUAL: "vim", EDITOR: "nano" }, "/a/b.ts")).toEqual([
      "vim",
      "/a/b.ts",
    ]);
  });

  test("falls back to $EDITOR when $VISUAL is unset", () => {
    expect(buildEditorCommand({ EDITOR: "nano" }, "/a/b.ts")).toEqual([
      "nano",
      "/a/b.ts",
    ]);
  });

  test("splits a multi-word editor command into argv", () => {
    expect(buildEditorCommand({ EDITOR: "code -g" }, "/a/b.ts")).toEqual([
      "code",
      "-g",
      "/a/b.ts",
    ]);
  });

  test("falls back to `open -t` on darwin when no editor env is set", () => {
    expect(buildEditorCommand({}, "/a/b.ts", "darwin")).toEqual([
      "open",
      "-t",
      "/a/b.ts",
    ]);
  });

  test("falls back to `code` off darwin when no editor env is set", () => {
    expect(buildEditorCommand({}, "/a/b.ts", "linux")).toEqual([
      "code",
      "/a/b.ts",
    ]);
  });
});

describe("resolveRepoFile", () => {
  let repoRoot: string;
  let filePath: string;

  beforeAll(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), "entire-view-openfile-"));
    filePath = join(repoRoot, "src", "app.ts");
    await writeFile(join(repoRoot, "top.ts"), "// top\n");
    await Bun.write(filePath, "// app\n");
  });

  afterAll(async () => {
    await rm(repoRoot, { recursive: true, force: true });
  });

  test("resolves a repo-relative path to an absolute path within the repo", async () => {
    const result = await resolveRepoFile(repoRoot, "src/app.ts");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.path).toBe(filePath);
  });

  test("accepts an absolute path that is inside the repo", async () => {
    const result = await resolveRepoFile(repoRoot, filePath);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.path).toBe(filePath);
  });

  test("rejects a path traversal that escapes the repo", async () => {
    const result = await resolveRepoFile(repoRoot, "../../../etc/passwd");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/outside|traversal|repo/i);
  });

  test("rejects an absolute path outside the repo", async () => {
    const result = await resolveRepoFile(repoRoot, "/etc/passwd");
    expect(result.ok).toBe(false);
  });

  test("rejects a non-existent file inside the repo", async () => {
    const result = await resolveRepoFile(repoRoot, "src/missing.ts");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/exist|found/i);
  });

  test("rejects an empty path", async () => {
    const result = await resolveRepoFile(repoRoot, "");
    expect(result.ok).toBe(false);
  });
});
