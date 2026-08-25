import "../test-setup";
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { CanonicalSession } from "@entire-view/lib";
import { CanonicalSessionDetail } from "./CanonicalSessionDetail";

afterEach(cleanup);

const session: CanonicalSession = {
  sessionId: "stable-id", title: "Inspect canonical work", checkpointCount: 2,
  agents: ["Claude", "Cursor"], models: ["opus", "sonnet"], warnings: ["one malformed transcript line"],
  transcript: { session: { checkpointId: "aaaaaaaaaaaa", index: 0, sessionId: "stable-id", createdAt: "2026-01-01T10:00:00.000Z", filesTouched: ["src/app.ts"], tokenUsage: { inputTokens: 12, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 4, apiCallCount: 1 } }, items: [
    { kind: "user", text: "Build it", ts: "2026-01-01T10:00:00.000Z" },
    { kind: "assistant", text: "Done", ts: "2026-01-01T10:01:00.000Z" },
  ], warnings: [] },
  markers: [{ kind: "checkpoint", checkpointId: "aaaaaaaaaaaa", afterItem: 1, positioned: true, label: "Checkpoint aaaaaaaaaaaa" }],
};

test("renders a readable canonical transcript, marker, warning, and mobile detail sheet", async () => {
  const page = render(<CanonicalSessionDetail sessionId="stable-id" fetchSession={() => Promise.resolve(session)} />);
  await page.findByRole("heading", { name: "Inspect canonical work" });
  expect(page.getByText("Build it").closest("[data-speaker]")?.getAttribute("data-speaker")).toBe("user");
  expect(page.getByText("Done").closest("[data-speaker]")?.getAttribute("data-speaker")).toBe("assistant");
  expect(page.getByText("Checkpoint aaaaaaaaaaaa")).toBeTruthy();
  expect(page.getByRole("alert").textContent).toContain("one malformed transcript line");
  fireEvent.click(page.getByRole("button", { name: "Open Session details" }));
  expect(page.getByRole("dialog", { name: "Session details" })).toBeTruthy();
  expect(page.getAllByText("Claude, Cursor")).toHaveLength(2);
});

test("shows a focused, navigable missing Session state", async () => {
  const page = render(<CanonicalSessionDetail sessionId="missing" fetchSession={() => Promise.resolve(undefined)} onBack={() => {}} />);
  const back = await page.findByRole("button", { name: "Back to Sessions" });
  expect(page.getByText("Session not found")).toBeTruthy();
  expect(document.activeElement).toBe(back);
});

test("refreshes the stable Session detail on a repository event", async () => {
  let push: (() => void) | undefined;
  let calls = 0;
  const page = render(<CanonicalSessionDetail sessionId="stable-id" fetchSession={() => Promise.resolve({ ...session, title: `Revision ${++calls}` })} subscribe={({ onSnapshot }) => { push = onSnapshot; return { close() {} }; }} />);
  await page.findByRole("heading", { name: "Revision 1" });
  push?.();
  await page.findByRole("heading", { name: "Revision 2" });
});
