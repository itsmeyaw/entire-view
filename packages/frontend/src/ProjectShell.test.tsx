import "../test-setup";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { LogicalSession, Project } from "@entire-view/lib";
import { ProjectShell } from "./ProjectShell";
import type { SubscribeToSnapshotsOptions } from "@/lib/events";

afterEach(cleanup);

const project: Project = { name: "local-project", repoRoot: "/repo" };
const noSnapshotSubscription = () => ({ close() {} });
const session: LogicalSession = {
  id: "session-123456789", title: "Session session-123", checkpointCount: 1,
  status: "committed", degraded: false, branchContexts: [], segments: [], agent: "Claude", model: "opus",
};

const liveDegradedSession: LogicalSession = {
  ...session,
  id: "session-live",
  title: "Live session",
  status: "live",
  degraded: true,
  checkpointCount: 2,
  branchContexts: [
    { ref: "feature/sessions", worktreePath: "/repo/.worktrees/sessions" },
    { ref: "origin/main" },
  ],
};

describe("ProjectShell", () => {
  test("renders directly at /sessions with accessible fixed Project navigation", async () => {
    window.history.replaceState({}, "", "/sessions");
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [session], warnings: [] })} subscribeToSnapshots={noSnapshotSubscription} />);
    await waitFor(() => expect(page.getByRole("heading", { name: "Sessions" })).toBeTruthy());
    expect(page.getByRole("navigation", { name: "Project navigation" }).textContent).toContain("Sessions");
    expect(page.queryByText("Branches")).toBeNull();
    expect(page.getByRole("button", { name: /session session-123/i })).toBeTruthy();
    await page.findByText(session.title);
  });

  test("renders structured branch context and status semantics without relying on color", async () => {
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [liveDegradedSession], warnings: [] })} subscribeToSnapshots={noSnapshotSubscription} />);
    const row = await page.findByRole("button", { name: /session live session/i });
    expect(row.textContent).toContain("Live");
    expect(row.textContent).toContain("Degraded");
    expect(row.textContent).toContain("Branch context: feature/sessions (worktree), origin/main");
    expect(row.textContent).toContain("Claude · opus · 2 checkpoints");
  });

  test("uses injected navigation when Sessions is keyboard activated", async () => {
    const navigate = (path: string) => calls.push(path);
    const calls: string[] = [];
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [session], warnings: [] })} subscribeToSnapshots={noSnapshotSubscription} navigate={navigate} />);
    await page.findByText(session.title);
    const link = page.getByRole("link", { name: "Sessions" });
    fireEvent.keyDown(link, { key: "Enter" });
    expect(calls).toEqual(["/sessions"]);
  });

  test("collapses desktop navigation and restores it", async () => {
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [], warnings: [] })} subscribeToSnapshots={noSnapshotSubscription} />);
    await page.findByText("No committed sessions found.");
    fireEvent.click(page.getByRole("button", { name: "Collapse Project navigation" }));
    expect(page.queryByRole("navigation", { name: "Project navigation" })).toBeNull();
    expect(page.getByRole("button", { name: "Expand Project navigation" })).toBeTruthy();
    fireEvent.click(page.getByRole("button", { name: "Expand Project navigation" }));
    expect(page.getByRole("navigation", { name: "Project navigation" })).toBeTruthy();
  });

  test("opens and closes mobile navigation as an accessible focused dialog", async () => {
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [], warnings: [] })} subscribeToSnapshots={noSnapshotSubscription} />);
    await page.findByText("No committed sessions found.");
    const trigger = page.getByRole("button", { name: "Open Project navigation" });
    fireEvent.click(trigger);
    const dialog = page.getByRole("dialog", { name: "Project navigation" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(page.getByRole("button", { name: "Close Project navigation" }));
    fireEvent.click(page.getByRole("button", { name: "Close Project navigation" }));
    expect(page.queryByRole("dialog", { name: "Project navigation" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

test("keeps visible session contents while reconnecting and a live refresh fails", async () => {
  let push: (() => void) | undefined;
  let reconnect: (() => void) | undefined;
  let calls = 0;
  const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => {
    calls += 1;
    return calls === 1 ? Promise.resolve({ sessions: [session], warnings: [] }) : Promise.reject(new Error("disconnected"));
  }} subscribeToSnapshots={({ onSnapshot, onStatus }: SubscribeToSnapshotsOptions) => {
    push = () => onSnapshot({} as never);
    reconnect = () => onStatus("reconnecting");
    return { close() {} };
  }} />);
  await page.findByText(session.title);
  await act(async () => {
    reconnect?.();
    push?.();
    await Promise.resolve();
  });
  expect(page.getByText(session.title)).toBeTruthy();
  expect(page.getByRole("status").textContent).toContain("Showing stale content while reconnecting");
});
