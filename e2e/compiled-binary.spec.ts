import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

test("compiled binary embeds the Project Sessions SPA", async ({ page, request }) => {
  const repo = await mkdtemp(join(tmpdir(), "entire-view-browser-"));
  const init = spawn("git", ["init", "-q", "-b", "main"], { cwd: repo });
  await new Promise<void>((resolve, reject) => init.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`git init failed: ${code}`))));
  const binary = join(process.cwd(), "dist-bin", "darwin-arm64", "entire-view");
  const child = spawn(binary, [], { cwd: repo, env: { ...process.env, ENTIRE_VIEW_PORT: "0" } });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  try {
    await expect.poll(() => output.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1], { timeout: 20_000 }).toBeTruthy();
    const baseURL = `http://127.0.0.1:${output.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1]}`;
    const project = await request.get(`${baseURL}/trpc/project?input=${encodeURIComponent(JSON.stringify({ json: null }))}`);
    const sessions = await request.get(`${baseURL}/trpc/sessions?input=${encodeURIComponent(JSON.stringify({ json: { limit: 10 } }))}`);
    expect(project.ok()).toBeTruthy();
    expect(sessions.ok()).toBeTruthy();
    await page.goto(`${baseURL}/sessions`);
    await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();
    await expect(page.locator("script[src]")).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Open Project navigation" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  } finally {
    child.kill("SIGTERM");
    await rm(repo, { recursive: true, force: true });
  }
});
