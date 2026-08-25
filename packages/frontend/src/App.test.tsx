import "../test-setup";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { Project } from "@entire-view/lib";
import App from "./App";

afterEach(() => {
  cleanup();
  window.location.href = "http://localhost/sessions";
});

const project: Project = { name: "local-project", repoRoot: "/repo" };
const shellProps = {
  fetchProject: () => Promise.resolve(project),
  fetchSessions: () => Promise.resolve({ sessions: [], warnings: [] }),
  subscribeToSnapshots: () => ({ close() {} }),
};

test("canonically redirects the root to /sessions", async () => {
  window.location.href = "http://localhost/";
  render(<App {...shellProps} />);
  await act(async () => {});
  expect(window.location.pathname).toBe("/sessions");
});

test("uses client navigation and remains on Sessions after popstate back and forward", async () => {
  window.location.href = "http://localhost/sessions";
  const page = render(<App {...shellProps} />);
  await page.findByText("No committed sessions found.");

  fireEvent.click(page.getByRole("link", { name: "Sessions" }));
  expect(page.container.firstElementChild?.getAttribute("data-route")).toBe("/sessions");

  await act(async () => {
    window.history.back();
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(window.location.pathname).toBe("/sessions");

  await act(async () => {
    window.history.forward();
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(page.container.firstElementChild?.getAttribute("data-route")).toBe("/sessions");
});
