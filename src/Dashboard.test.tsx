// Register happy-dom globals (document/window) BEFORE importing Testing
// Library. ESM evaluates imports in source order, so this side-effect import
// must stay first. Scoping registration here (rather than a global bunfig
// preload) keeps Bun's native fetch/Response intact for the server tests.
import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { Dashboard } from "./Dashboard";
import { emptySnapshot, type DomainSnapshot } from "@/shared/snapshot";

afterEach(() => {
  cleanup();
});

/** A fetcher that resolves to a fixed snapshot, avoiding real network I/O. */
function fixedSnapshot(snapshot: DomainSnapshot): () => Promise<DomainSnapshot> {
  return () => Promise.resolve(snapshot);
}

describe("Dashboard", () => {
  test("renders the entire-view header", async () => {
    const { getByRole } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(emptySnapshot("/repo"))} />,
    );

    await waitFor(() => {
      expect(getByRole("banner").textContent).toContain("entire-view");
    });
  });

  test("renders the empty state when there are no lanes", async () => {
    const { findByText } = render(
      <Dashboard fetchSnapshot={fixedSnapshot(emptySnapshot("/repo"))} />,
    );

    expect(await findByText(/no active branches/i)).toBeDefined();
  });

  test("does not show the empty state while loading", () => {
    // A pending promise keeps the component in its loading state.
    const { queryByText } = render(
      <Dashboard fetchSnapshot={() => new Promise(() => {})} />,
    );

    expect(queryByText(/no active branches/i)).toBeNull();
  });
});
