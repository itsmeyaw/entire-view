import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { BranchDetail } from "./BranchDetail";
import type { BranchDetail as BranchDetailData } from "@/shared/snapshot";

afterEach(() => {
  cleanup();
});

/** A minimal-but-valid branch detail, with fields overridable per test. */
function detail(overrides: Partial<BranchDetailData> = {}): BranchDetailData {
  return {
    branch: "feature/work",
    base: "main",
    commitsAhead: [],
    timeline: [],
    stats: {
      totalTokens: {
        inputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        apiCallCount: 0,
      },
      filesTouchedCount: 0,
      sessionCount: 0,
      checkpointCount: 0,
    },
    ...overrides,
  };
}

function fixed(d: BranchDetailData): () => Promise<BranchDetailData> {
  return () => Promise.resolve(d);
}

describe("BranchDetail — trail section (#8)", () => {
  test("renders summary, risk, review findings, and security notes when a trail is present", async () => {
    const d = detail({
      trail: {
        title: "Add the widget",
        summary: "This trail adds a widget and wires it up.",
        status: "open",
        risk: "medium",
        reviewFindings: [
          {
            title: "Possible nil dereference",
            body: "widget may be undefined at line 12.",
            severity: "high",
            filePath: "src/widget.ts",
          },
        ],
        securityNotes: ["No secrets detected in the diff."],
      },
    });
    const { findByTestId, getByText } = render(
      <BranchDetail branch="feature/work" fetchBranchDetail={fixed(d)} />,
    );

    const section = await findByTestId("branch-trail");
    expect(section).toBeDefined();
    // summary
    expect(getByText(/This trail adds a widget/)).toBeDefined();
    // risk badge
    expect(getByText(/medium/i)).toBeDefined();
    // review finding
    expect(getByText(/Possible nil dereference/)).toBeDefined();
    expect(getByText(/src\/widget\.ts/)).toBeDefined();
    // security note
    expect(getByText(/No secrets detected/)).toBeDefined();
  });

  test("omits the trail section entirely when the branch has no trail", async () => {
    const { findByTestId, queryByTestId } = render(
      <BranchDetail branch="feature/work" fetchBranchDetail={fixed(detail())} />,
    );
    // wait until the detail has rendered (the panel testid appears)
    await findByTestId("branch-detail");
    // no empty shell — the trail section must be absent
    expect(queryByTestId("branch-trail")).toBeNull();
  });
});
