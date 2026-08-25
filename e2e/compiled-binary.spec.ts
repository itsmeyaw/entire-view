import { test, expect } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

async function run(command: string, args: string[], cwd: string): Promise<void> {
  const child = spawn(command, args, { cwd });
  await new Promise<void>((resolve, reject) => child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed: ${code}`))));
}

async function createFixture(repo: string): Promise<void> {
  const checkpoint = "aaaaaaaaaaaa";
  await run("git", ["init", "-q", "-b", "main"], repo);
  await run("git", ["config", "user.email", "browser@example.com"], repo);
  await run("git", ["config", "user.name", "Browser fixture"], repo);
  await run("git", ["commit", "--allow-empty", "-qm", "initial"], repo);
  await run("git", ["commit", "--allow-empty", "-qm", "record session", "-m", `Entire-Checkpoint: ${checkpoint}`], repo);
  await run("git", ["checkout", "--orphan", "entire/checkpoints/v1"], repo);
  const shard = join(repo, checkpoint.slice(0, 2), checkpoint.slice(2));
  await mkdir(join(shard, "0"), { recursive: true });
  await mkdir(join(shard, "1"), { recursive: true });
  await writeFile(join(shard, "0", "metadata.json"), JSON.stringify({ session_id: "browser-session", first_prompt: "Verify compiled Sessions", agent: "Claude", model: "opus", created_at: "2026-01-01T10:00:00.000Z", files_touched: ["src/app.ts"], token_usage: { input_tokens: 8, output_tokens: 2 } }));
  await writeFile(join(shard, "0", "full.jsonl"), `${JSON.stringify({ type: "user", timestamp: "2026-01-01T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "Verify the canonical transcript" }] } })}\n${JSON.stringify({ type: "assistant", timestamp: "2026-01-01T10:01:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "Canonical response" }] } })}\n`);
  await writeFile(join(shard, "1", "metadata.json"), JSON.stringify({ intent: "Anonymous fixture" }));
  for (let index = 2; index < 102; index += 1) {
    await mkdir(join(shard, String(index)), { recursive: true });
    await writeFile(join(shard, String(index), "metadata.json"), JSON.stringify({ session_id: `browser-page-${index}`, first_prompt: `Browser page ${String(index).padStart(3, "0")}`, agent: "Claude", model: "opus" }));
  }
  await run("git", ["add", "."], repo);
  await run("git", ["commit", "-qm", "checkpoint data"], repo);
  await run("git", ["checkout", "-q", "main"], repo);
}

test("compiled binary embeds the Project Sessions SPA with responsive history-safe navigation", async ({ page, request }) => {
  const repo = await mkdtemp(join(tmpdir(), "entire-view-browser-"));
  await createFixture(repo);
  const binary = join(process.cwd(), "dist-bin", "darwin-arm64", "entire-view");
  const child = spawn(binary, [], { cwd: repo, env: { ...process.env, ENTIRE_VIEW_PORT: "0" } });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  try {
    await expect.poll(() => output.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1], { timeout: 20_000 }).toBeTruthy();
    const baseURL = `http://127.0.0.1:${output.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1]}`;
    const project = await request.get(`${baseURL}/trpc/project?input=${encodeURIComponent(JSON.stringify({ json: null }))}`);
    const sessions = await request.get(`${baseURL}/trpc/sessions?input=${encodeURIComponent(JSON.stringify({ json: { limit: 200 } }))}`);
    expect(project.ok()).toBeTruthy();
    expect(sessions.ok()).toBeTruthy();
    await expect(project.json()).resolves.toEqual(expect.objectContaining({ result: expect.objectContaining({ data: expect.objectContaining({ name: expect.stringContaining("entire-view-browser-") }) }) }));
    await expect(sessions.json()).resolves.toEqual(expect.objectContaining({ result: expect.objectContaining({ data: expect.objectContaining({ sessions: expect.arrayContaining([expect.objectContaining({ title: "Browser page 002", status: "committed", checkpointCount: 1 })]) }) }) }));
    await page.goto(`${baseURL}/sessions`);
    await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Load more sessions" })).toBeVisible();
    await page.getByRole("button", { name: "Load more sessions" }).click();
    await expect(page).toHaveURL(/cursor=/);
    const loadedSessionCount = await page.locator('button[aria-label^="session "]').count();
    const copiedSessionsURL = page.url();
    await page.goto(copiedSessionsURL);
    await expect(page.getByRole("button", { name: /session browser page 101/i })).toBeVisible();
    await expect(page.locator('button[aria-label^="session "]')).toHaveCount(loadedSessionCount);
    await page.getByRole("textbox", { name: "Branch Context" }).fill("main");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/branch=main/);
    await page.getByRole("searchbox", { name: "Search Sessions" }).fill("Verify compiled Sessions");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByRole("button", { name: /session verify compiled sessions/i })).toContainText("Branch context: main (worktree)");
    await expect(page.getByRole("button", { name: /session verify compiled sessions/i })).toContainText("Committed · Claude · opus · 1 checkpoint");
    await page.getByRole("button", { name: /session verify compiled sessions/i }).click();
    await expect(page).toHaveURL(/\/sessions\/browser-session\?q=Verify\+compiled\+Sessions&branch=main$/);
    await expect(page.getByRole("heading", { name: "Verify compiled Sessions" })).toBeVisible();
    await expect(page.getByText("Verify the canonical transcript")).toBeVisible();
    await expect(page.getByText("Canonical response")).toBeVisible();
    await expect(page.getByText("Checkpoint aaaaaaaaaaaa")).toBeVisible();
    await expect(page.getByText("Landing commit", { exact: true })).toBeVisible();
    await expect(page.getByText("Claude")).toBeVisible();
    await expect(page.getByText("opus")).toBeVisible();
    await expect(page.locator("script[src]")).toHaveCount(1);
    await expect(page.locator("script[src]").first()).toHaveAttribute("src", /\/assets\//);
    await page.getByRole("button", { name: "Back to Sessions" }).click();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByRole("button", { name: "Collapse Project navigation" })).toBeVisible();
    await page.getByRole("button", { name: "Open diagnostics" }).click();
    await expect(page.getByRole("dialog", { name: "Project diagnostics" })).toContainText("Repository");
    await expect(page.getByRole("dialog", { name: "Project diagnostics" })).toContainText("entire/checkpoints/v1");
    await page.keyboard.press("Escape");

    // A live write reaches the single project change stream without a page reload.
    await mkdir(join(repo, ".git", "entire-sessions"), { recursive: true });
    await writeFile(join(repo, ".git", "entire-sessions", "live-browser.json"), JSON.stringify({ session_id: "live-browser", branch: "main", last_prompt: "Observe a live mutation", phase: "active" }));
    await expect(page.getByRole("button", { name: /session observe a live mutation/i })).toBeVisible({ timeout: 8_000 });
    await page.context().setOffline(true);
    await writeFile(join(repo, ".git", "entire-sessions", "live-browser.json"), JSON.stringify({ session_id: "live-browser", branch: "main", last_prompt: "Observe a reconnect", phase: "active" }));
    await expect(page.getByRole("status")).toContainText(/reconnecting|cached/i, { timeout: 8_000 });
    await page.context().setOffline(false);
    await expect(page.getByRole("status")).toContainText("Connected", { timeout: 8_000 });
    await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Open Project navigation" })).toBeVisible();
    await page.getByRole("button", { name: "Open Project navigation" }).click();
    await expect(page.getByRole("dialog", { name: "Project navigation" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Close Project navigation" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("dialog", { name: "Project navigation" }).getByRole("link", { name: "Sessions" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Close Project navigation" })).toBeFocused();
    await page.getByRole("button", { name: "Close Project navigation" }).press("Escape");
    await expect(page.getByRole("dialog", { name: "Project navigation" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Open Project navigation" })).toBeFocused();
    await page.getByRole("button", { name: "Open Project navigation" }).click();
    await page.getByRole("link", { name: "Sessions" }).press("Enter");
    await expect(page.getByRole("dialog", { name: "Project navigation" })).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
  } finally {
    child.kill("SIGTERM");
    await rm(repo, { recursive: true, force: true });
  }
});
