import { describe, expect, test } from "bun:test";
import { appRouter } from "./router";

const caller = appRouter.createCaller({
  repoDir: process.cwd(),
  spawnEditor() {},
  editorEnv: {},
});

describe("project-first tRPC queries", () => {
  test("returns one fixed local Project without repository switching", async () => {
    const project = await caller.project();
    expect(project).toEqual(expect.objectContaining({ name: expect.any(String), repoRoot: expect.any(String) }));
    expect(project).not.toHaveProperty("projects");
  });

  test("returns a bounded logical Sessions projection", async () => {
    const result = await caller.sessions({ limit: 10 });
    expect(result.sessions.length).toBeLessThanOrEqual(10);
    expect(Array.isArray(result.warnings)).toBe(true);
  });

  test("returns typed repository diagnostics without making unfamiliar data blocking", async () => {
    const diagnostics = await caller.diagnostics();
    expect(diagnostics).toEqual(expect.objectContaining({
      repoPath: expect.any(String), worktrees: expect.any(Array),
      refresh: expect.objectContaining({ state: "connected" }), warnings: expect.any(Array),
    }));
  });

  test("exposes an exact logical Session detail query without checkpoint-local addressing", async () => {
    const result = await caller.canonicalSession({ sessionId: "not-present" });
    expect(result).toBeNull();
  });
});
