import "../test-setup";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { CanonicalSession, Project } from "@entire-view/lib";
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

test("restores Session search and filters from a direct URL and browser history", async () => {
  const requests: unknown[] = [];
  const fetchSessions = (input = {}) => {
    requests.push(input);
    return Promise.resolve({ sessions: [], warnings: [] });
  };
  window.location.href = "http://localhost/sessions?q=reader&branch=main&agent=Claude&model=opus";
  const page = render(<App {...shellProps} fetchSessions={fetchSessions} />);

  await page.findByText("No committed sessions found.");
  expect(requests[0]).toEqual({ search: "reader", branches: ["main"], agents: ["Claude"], models: ["opus"] });

  await act(async () => {
    window.history.pushState({}, "", "/sessions?q=other&branch=feature");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() => expect(requests).toContainEqual({ search: "other", branches: ["feature"] }));
});

test("opens a direct stable logical Session URL and returns through browser history", async () => {
  const detail: CanonicalSession = { sessionId: "stable", title: "Deep linked Session", checkpointCount: 1, agents: [], models: [], warnings: [], markers: [], transcript: { session: { checkpointId: "aaaaaaaaaaaa", index: 0 }, items: [], warnings: [] } };
  window.location.href = "http://localhost/sessions/stable?q=reader&branch=main";
  const page = render(<App {...shellProps} fetchCanonicalSession={() => Promise.resolve(detail)} />);
  await page.findByRole("heading", { name: "Deep linked Session" });
  expect(page.container.firstElementChild?.getAttribute("data-route")).toBe("/sessions/stable?q=reader&branch=main");
  fireEvent.click(page.getByRole("button", { name: "Back to Sessions" }));
  await page.findByRole("heading", { name: "Sessions" });
  expect(window.location.search).toBe("?q=reader&branch=main");
});
