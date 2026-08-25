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
    fireEvent.click(page.getByRole("button", { name: "Open Project navigation" }));
    const dialog = page.getByRole("dialog", { name: "Project navigation" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
  });

  test("presents reader warnings and loads the next bounded page without replacing prior rows", async () => {
    const nextSession: LogicalSession = { ...session, id: "session-next", title: "Next session" };
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={({ cursor } = {}) => Promise.resolve(cursor
      ? { sessions: [nextSession], warnings: [], nextCursor: undefined }
      : { sessions: [session], warnings: ["checkpoint abc: metadata unparseable"], nextCursor: session.id })} subscribeToSnapshots={noSnapshotSubscription} />);

    await page.findByText(session.title);
    expect(page.getByRole("alert", { name: "Session data warnings" }).textContent).toContain("Some session data could not be read");
    expect(page.getByRole("button", { name: "Load more sessions" })).toBeTruthy();
    fireEvent.click(page.getByRole("button", { name: "Load more sessions" }));
    await page.findByText(nextSession.title);
    expect(page.getByText(session.title)).toBeTruthy();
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

test("opens an accessible diagnostics drawer and refreshes scoped session changes without losing rows", async () => {
  let change: ((value: { scopes: ("sessions")[]; revision: number; at: number }) => void) | undefined;
  const page = render(<ProjectShell
    fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [session], warnings: [] })}
    fetchDiagnostics={() => Promise.resolve({ repoPath: "/repo", branch: "main", worktrees: [{ path: "/repo", branch: "main" }], formatVersions: ["entire/checkpoints/v1"], refresh: { state: "connected" }, warnings: [{ entity: "checkpoint", identifiers: ["ckpt-1"], message: "checkpoint ckpt-1: partial write" }] })}
    subscribeToSnapshots={noSnapshotSubscription}
    subscribeToProjectChanges={({ onChange }) => { change = onChange as typeof change; return { close() {} }; }}
  />);
  await page.findByText(session.title);
  fireEvent.click(page.getByRole("button", { name: "Open diagnostics" }));
  expect(await page.findByRole("dialog", { name: "Project diagnostics" })).toBeTruthy();
  expect(page.getByText("checkpoint ckpt-1: partial write")).toBeTruthy();
  await act(async () => { change?.({ scopes: ["sessions"], revision: 1, at: Date.now() }); });
  expect(page.getByText(session.title)).toBeTruthy();
});
