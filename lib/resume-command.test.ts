import { describe, expect, test } from "bun:test";
import { buildResumeCommand } from "./resume-command";
import type { Session } from "@/shared/snapshot";

const SESSION: Session = {
  checkpointId: "90bb4c56307d",
  index: 0,
  sessionId: "b591971e-f20a-4d42-9916-f8de02d0f617",
  agent: "Claude Code",
};

describe("buildResumeCommand", () => {
  test("produces the documented `entire session resume <branch>` command", () => {
    // Source: entire-cli/README.md — "entire session resume <branch>".
    expect(buildResumeCommand({ branch: "main", session: SESSION })).toBe(
      "entire session resume main",
    );
  });

  test("leaves a slash-containing branch unquoted (shell-safe)", () => {
    expect(buildResumeCommand({ branch: "feature/foo-bar" })).toBe(
      "entire session resume feature/foo-bar",
    );
  });

  test("single-quotes a branch containing shell-unsafe characters", () => {
    // A space is not a legal git branch char, but guard defensively anyway so
    // the produced command is always safe to paste into a shell.
    expect(buildResumeCommand({ branch: "weird branch" })).toBe(
      "entire session resume 'weird branch'",
    );
  });

  test("escapes embedded single quotes safely", () => {
    expect(buildResumeCommand({ branch: "it's" })).toBe(
      "entire session resume 'it'\\''s'",
    );
  });

  test("does not depend on the session object (branch-level command)", () => {
    // The command is branch-scoped per entire's CLI; passing no session still
    // yields the correct command.
    expect(buildResumeCommand({ branch: "main" })).toBe(
      "entire session resume main",
    );
  });
});
