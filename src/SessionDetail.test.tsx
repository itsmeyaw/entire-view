import "../test-setup";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SessionDetail } from "./SessionDetail";
import type { LandingCommit, Session, Transcript } from "@/shared/snapshot";
import { buildResumeCommand } from "@/lib/resume-command";

afterEach(() => {
  cleanup();
});

const SESSION: Session = {
  checkpointId: "90bb4c56307d",
  index: 0,
  sessionId: "b591971e-f20a-4d42-9916-f8de02d0f617",
  agent: "Claude Code",
  model: "claude-opus-4-8",
  strategy: "manual-commit",
  createdAt: "2026-07-09T20:29:37.684Z",
  filesTouched: ["CLAUDE.md", "README.md"],
  tokenUsage: {
    inputTokens: 41617,
    cacheCreationTokens: 364236,
    cacheReadTokens: 2588111,
    outputTokens: 49166,
    apiCallCount: 44,
    subagentTokens: {
      inputTokens: 10,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 20,
      apiCallCount: 3,
    },
  },
  attribution: {
    agentLines: 5,
    humanLines: 71,
    agentPercentage: 6.5,
    totalLines: 76,
  },
};

const TRANSCRIPT: Transcript = {
  session: SESSION,
  items: [
    { kind: "user", text: "explore the repo", ts: "2026-07-09T20:00:00Z" },
    { kind: "assistant", text: "I'll read the README." },
    {
      kind: "tool-call",
      name: "Bash",
      toolUseId: "toolu_abc",
      summary: "cat README.md",
      argsJson: '{\n  "command": "cat README.md"\n}',
      resultJson: '{\n  "output": "# Entire CLI\\nhello"\n}',
    },
  ],
  warnings: [],
};

function fixed(transcript: Transcript): () => Promise<Transcript> {
  return () => Promise.resolve(transcript);
}

const LANDING: LandingCommit = {
  checkpointId: "90bb4c56307d",
  sha: "a".repeat(40),
  shortSha: "aaaaaaa",
  subject: "feat: land the work",
  message: "feat: land the work\n\nEntire-Checkpoint: 90bb4c56307d",
  committedAt: "2026-07-09T20:30:00.000Z",
  author: "Test",
  trailers: {
    checkpoint: "90bb4c56307d",
    session: "b591971e-f20a-4d42-9916-f8de02d0f617",
    strategy: "manual-commit",
    attribution: "73% agent (146/200 lines)",
  },
  attribution: {
    agentPercentage: 73,
    agentLines: 146,
    totalLines: 200,
    humanLines: 54,
  },
  base: "main",
  commitsAhead: 2,
  files: [
    {
      path: "src/foo.ts",
      status: "modified",
      addedLines: 1,
      removedLines: 1,
      hunks: [
        {
          header: "@@ -1,1 +1,1 @@",
          lines: [
            { kind: "removed", content: "const b = 2;" },
            { kind: "added", content: "const b = 3;" },
          ],
        },
      ],
    },
  ],
};

function fixedLanding(
  lc: LandingCommit | undefined,
): () => Promise<LandingCommit | undefined> {
  return () => Promise.resolve(lc);
}

describe("SessionDetail", () => {
  test("renders the transcript chat-style in order (user then assistant)", async () => {
    const { findByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    expect(await findByText("explore the repo")).toBeDefined();
    expect(await findByText("I'll read the README.")).toBeDefined();
  });

  test("marks the start of the conversation with a Conversation header", async () => {
    const { findByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // A clear divider header separates commit metadata from the chat.
    expect(await findByText("Conversation")).toBeDefined();
  });

  test("shows full token breakdown including subagent tokens", async () => {
    const { findByText, getByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // input / cache creation / cache read / output / api calls
    expect(await findByText(/41,?617/)).toBeDefined();
    expect(getByText(/364,?236/)).toBeDefined();
    expect(getByText(/2,?588,?111/)).toBeDefined();
    expect(getByText(/49,?166/)).toBeDefined();
    expect(getByText(/\b44\b/)).toBeDefined();
    // subagent tokens surfaced when present
    expect(getByText(/subagent/i)).toBeDefined();
  });

  test("shows session metadata: full ids, timestamps, agent/strategy, attribution", async () => {
    const { findByText, getByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // full ids, never truncated
    expect(await findByText(/b591971e-f20a-4d42-9916-f8de02d0f617/)).toBeDefined();
    expect(getByText(/90bb4c56307d/)).toBeDefined();
    expect(getByText(/Claude Code/)).toBeDefined();
    expect(getByText(/manual-commit/)).toBeDefined();
    // attribution agent share
    expect(getByText(/6\.5/)).toBeDefined();
  });

  test("renders the created timestamp as a readable string, not the raw ISO", async () => {
    const { findByText, queryByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // A readable, locale-formatted date — month name present, not the raw ISO.
    const readable = new Date(SESSION.createdAt!).toLocaleString();
    expect(await findByText(readable)).toBeDefined();
    expect(queryByText("2026-07-09T20:29:37.684Z")).toBeNull();
  });

  test("does not list files touched in metadata (redundant with the commit diff)", async () => {
    const { findByText, queryByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // metadata is present…
    expect(await findByText(/b591971e-f20a-4d42-9916-f8de02d0f617/)).toBeDefined();
    // …but the touched-file list is gone (CLAUDE.md appears only there).
    expect(queryByText(/CLAUDE\.md/)).toBeNull();
    expect(queryByText(/files touched/i)).toBeNull();
  });

  test("tool-call rows are collapsed by default (summary shown, args/result hidden)", async () => {
    const { findByText, queryByText, getByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // collapsed row shows the tool name + short summary
    expect(await findByText("Bash")).toBeDefined();
    expect(getByText("cat README.md")).toBeDefined();
    // full args/result are NOT visible until expanded
    expect(queryByText(/# Entire CLI/)).toBeNull();
  });

  test("expanding a tool-call row reveals full args and result", async () => {
    const { findByRole, findByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
      />,
    );
    // The row is a native <details>/<summary> disclosure; click to open.
    const toggle = await findByRole("button", { name: /Bash/i });
    fireEvent.click(toggle);
    expect(await findByText(/# Entire CLI/)).toBeDefined();
  });

  test("fetches its own transcript from (checkpointId, index) when no fetcher override is unnecessary — uses the injected one", async () => {
    let calledWith: [string, number] | undefined;
    const fetcher = (cid: string, idx: number): Promise<Transcript> => {
      calledWith = [cid, idx];
      return Promise.resolve(TRANSCRIPT);
    };
    const { findByText } = render(
      <SessionDetail
        checkpointId="90bb4c56307d"
        index={0}
        fetchTranscript={fetcher}
      />,
    );
    await findByText("explore the repo");
    expect(calledWith).toEqual(["90bb4c56307d", 0]);
  });

  test("renders a warning banner when the transcript carries warnings", async () => {
    const withWarn: Transcript = {
      ...TRANSCRIPT,
      warnings: ["transcript: unparseable line skipped as unknown"],
    };
    const { findByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(withWarn)}
      />,
    );
    expect(await findByText(/unparseable line/)).toBeDefined();
  });

  test("re-fetches the transcript when followKey changes (follows new turns, #7)", async () => {
    let calls = 0;
    const fetcher = (): Promise<Transcript> => {
      calls += 1;
      return Promise.resolve({
        ...TRANSCRIPT,
        items: [{ kind: "user", text: `turn ${calls}` }],
      });
    };

    const { findByText, rerender } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fetcher}
        followKey="turn-a"
      />,
    );
    expect(await findByText("turn 1")).toBeDefined();

    // A live SSE update advances the turn; a new followKey re-fetches.
    rerender(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fetcher}
        followKey="turn-b"
      />,
    );
    expect(await findByText("turn 2")).toBeDefined();
    expect(calls).toBe(2);
  });

  test("shows the landing commit's trailers and base→HEAD relation (#6)", async () => {
    const { findByTestId } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
        fetchLandingCommit={fixedLanding(LANDING)}
      />,
    );
    const section = await findByTestId("landing-commit");
    const text = section.textContent ?? "";
    // landing commit subject + short sha
    expect(text).toContain("feat: land the work");
    expect(text).toContain("aaaaaaa");
    // trailers surfaced
    expect(text).toContain("manual-commit");
    // base→HEAD relation
    expect(text).toMatch(/2 ahead of main/i);
  });

  test("renders the touched-file diff scoped to the landing commit (#6)", async () => {
    const { findByTestId, getByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
        fetchLandingCommit={fixedLanding(LANDING)}
      />,
    );
    expect(await findByTestId("diff-view")).toBeDefined();
    expect(getByText("const b = 3;")).toBeDefined();
    expect(getByText("const b = 2;")).toBeDefined();
  });

  test("gracefully omits the git-context section when there is no landing commit (#6)", async () => {
    const { findByText, queryByTestId } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
        fetchLandingCommit={fixedLanding(undefined)}
      />,
    );
    // transcript still renders
    expect(await findByText("explore the repo")).toBeDefined();
    // no diff view mounted
    expect(queryByTestId("diff-view")).toBeNull();
  });

  test("lays out the landing commit and the metadata+chat sidebar side-by-side", async () => {
    const { findByTestId, getByTestId } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
        fetchLandingCommit={fixedLanding(LANDING)}
      />,
    );
    // The wide middle column holds the landing commit…
    const commitColumn = await findByTestId("session-commit-column");
    expect(commitColumn.contains(getByTestId("landing-commit"))).toBe(true);
    // …and the right sidebar holds both the metadata header and the chat.
    const sidebar = getByTestId("session-sidebar");
    expect(sidebar.contains(getByTestId("session-metadata"))).toBe(true);
    expect(sidebar.textContent).toContain("Conversation");
    // The two columns are distinct siblings, not nested.
    expect(commitColumn.contains(sidebar)).toBe(false);
    expect(sidebar.contains(commitColumn)).toBe(false);
  });

  test("shows an empty-state in the middle column when there is no landing commit", async () => {
    const { findByTestId, getByTestId } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={fixed(TRANSCRIPT)}
        fetchLandingCommit={fixedLanding(undefined)}
      />,
    );
    // The middle column persists (stable geometry) with an explanatory message.
    const commitColumn = await findByTestId("session-commit-column");
    expect(commitColumn.textContent).toMatch(/no landing commit/i);
    // Sidebar chat still renders alongside it.
    expect(getByTestId("session-sidebar").textContent).toContain("Conversation");
  });

  test("shows a loading state, then the transcript", async () => {
    let resolve!: (t: Transcript) => void;
    const pending = new Promise<Transcript>((r) => {
      resolve = r;
    });
    const { getByText, findByText } = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        fetchTranscript={() => pending}
      />,
    );
    expect(getByText(/loading/i)).toBeDefined();
    resolve(TRANSCRIPT);
    await waitFor(() => {
      expect(findByText("explore the repo")).toBeDefined();
    });
  });
});

/* ==========================================================================
 * #9 — safe convenience actions (copy resume command, copy ids, open file).
 * ========================================================================== */
describe("SessionDetail — safe conveniences (#9)", () => {
  function renderWith(
    overrides: {
      copyText?: (t: string) => Promise<void>;
      branch?: string;
    } = {},
  ) {
    const copied: string[] = [];
    const utils = render(
      <SessionDetail
        checkpointId={SESSION.checkpointId}
        index={SESSION.index}
        session={SESSION}
        branch={overrides.branch ?? "main"}
        fetchTranscript={fixed(TRANSCRIPT)}
        copyText={
          overrides.copyText ??
          ((t: string) => {
            copied.push(t);
            return Promise.resolve();
          })
        }
      />,
    );
    return { ...utils, copied };
  }

  test("copy-resume copies the correct `entire session resume` command", async () => {
    const { findByTestId, copied } = renderWith({ branch: "feature/x" });
    const btn = await findByTestId("copy-resume");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(copied).toEqual([buildResumeCommand({ branch: "feature/x" })]);
    });
    expect(copied[0]).toBe("entire session resume feature/x");
  });

  test("copy-session-id copies the FULL session id (never truncated)", async () => {
    const { findByTestId, copied } = renderWith();
    const btn = await findByTestId("copy-session-id");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(copied).toEqual(["b591971e-f20a-4d42-9916-f8de02d0f617"]);
    });
  });

  test("copy-checkpoint-id copies the FULL checkpoint id", async () => {
    const { findByTestId, copied } = renderWith();
    const btn = await findByTestId("copy-checkpoint-id");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(copied).toEqual(["90bb4c56307d"]);
    });
  });

  test("the id copy buttons are icon-only (no visible text) but keep their accessible name", async () => {
    const { findByTestId, getByTestId } = renderWith();
    const sessionBtn = await findByTestId("copy-session-id");
    const checkpointBtn = getByTestId("copy-checkpoint-id");
    // Icon-only to save space: no visible text label…
    expect(sessionBtn.textContent?.trim()).toBe("");
    expect(checkpointBtn.textContent?.trim()).toBe("");
    // …but still reachable by assistive tech.
    expect(sessionBtn.getAttribute("aria-label")).toMatch(/session id/i);
    expect(checkpointBtn.getAttribute("aria-label")).toMatch(/checkpoint id/i);
  });

  test("the resume button keeps its visible text label", async () => {
    const { findByTestId } = renderWith({ branch: "feature/x" });
    const btn = await findByTestId("copy-resume");
    expect(btn.textContent).toMatch(/resume/i);
  });
});
