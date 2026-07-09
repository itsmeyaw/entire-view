import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { DiffView } from "./DiffView";
import type { FileDiff } from "@/shared/snapshot";

afterEach(() => {
  cleanup();
});

const MODIFIED: FileDiff = {
  path: "src/foo.ts",
  status: "modified",
  addedLines: 2,
  removedLines: 1,
  hunks: [
    {
      header: "@@ -1,3 +1,4 @@ function foo() {",
      lines: [
        { kind: "context", content: "const a = 1;" },
        { kind: "removed", content: "const b = 2;" },
        { kind: "added", content: "const b = 3;" },
        { kind: "added", content: "const c = 4;" },
        { kind: "context", content: "return a;" },
      ],
    },
  ],
};

describe("DiffView", () => {
  test("renders the file path and its add/remove stat", () => {
    const { getByText, getByTestId } = render(<DiffView files={[MODIFIED]} />);
    expect(getByText("src/foo.ts")).toBeDefined();
    // added/removed counts surfaced compactly in the per-file stat.
    const stat = getByTestId("diff-stat-src/foo.ts");
    expect(stat.textContent).toContain("+2");
    expect(stat.textContent).toContain("-1");
  });

  test("renders added and removed lines with distinguishing markers", () => {
    const { getByText } = render(<DiffView files={[MODIFIED]} />);
    // added line content present.
    const added = getByText("const c = 4;");
    expect(added).toBeDefined();
    // removed line content present.
    const removed = getByText("const b = 2;");
    expect(removed).toBeDefined();
    // added/removed rows are visually distinct (data-diff-line attribute).
    expect(added.closest("[data-diff-line='added']")).not.toBeNull();
    expect(removed.closest("[data-diff-line='removed']")).not.toBeNull();
  });

  test("renders the hunk header for context", () => {
    const { getByText } = render(<DiffView files={[MODIFIED]} />);
    expect(getByText(/@@ -1,3 \+1,4 @@/)).toBeDefined();
  });

  test("shows a binary-file notice with no lines", () => {
    const binary: FileDiff = {
      path: "img.png",
      status: "modified",
      binary: true,
      addedLines: 0,
      removedLines: 0,
      hunks: [],
    };
    const { getByText } = render(<DiffView files={[binary]} />);
    expect(getByText("img.png")).toBeDefined();
    expect(getByText(/binary/i)).toBeDefined();
  });

  test("renders an empty-state message when there are no files", () => {
    const { getByText } = render(<DiffView files={[]} />);
    expect(getByText(/no file changes/i)).toBeDefined();
  });
});
