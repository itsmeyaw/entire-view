import "../test-setup";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { LogicalSession, Project } from "@entire-view/lib";
import { ProjectShell } from "./ProjectShell";

afterEach(cleanup);

const project: Project = { name: "local-project", repoRoot: "/repo" };
const session: LogicalSession = {
  id: "session-123456789", title: "Session session-123", checkpointCount: 1,
  status: "committed", degraded: false, branchContexts: [], segments: [], agent: "Claude", model: "opus",
};

describe("ProjectShell", () => {
  test("renders directly at /sessions with accessible fixed Project navigation", async () => {
    window.history.replaceState({}, "", "/sessions");
    const page = render(<ProjectShell fetchProject={() => Promise.resolve(project)} fetchSessions={() => Promise.resolve({ sessions: [session], warnings: [] })} />);
    await waitFor(() => expect(page.getByRole("heading", { name: "Sessions" })).toBeTruthy());
    expect(page.getByRole("navigation", { name: "Project navigation" }).textContent).toContain("Sessions");
    expect(page.queryByText("Branches")).toBeNull();
    expect(page.getByRole("button", { name: /session session-123/i })).toBeTruthy();
  });
});
