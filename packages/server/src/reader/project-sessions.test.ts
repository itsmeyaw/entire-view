import { describe, expect, test } from "bun:test";
import { groupSessionSegments } from "./project-sessions";

describe("groupSessionSegments", () => {
  test("groups exact non-empty IDs while keeping anonymous segments separate", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same", agent: "Claude" },
      { checkpointId: "checkpoint-b", index: 1, sessionId: "same", model: "opus" },
      { checkpointId: "checkpoint-a", index: 2, sessionId: "" },
      { checkpointId: "checkpoint-b", index: 2 },
    ]);

    expect(sessions).toEqual([
      expect.objectContaining({ id: "session:same", checkpointCount: 2, degraded: false }),
      expect.objectContaining({ id: "anonymous:checkpoint-a:2", checkpointCount: 1, degraded: true }),
      expect.objectContaining({ id: "anonymous:checkpoint-b:2", checkpointCount: 1, degraded: true }),
    ]);
  });

  test("deduplicates the same committed segment discovered through multiple refs", () => {
    const sessions = groupSessionSegments([
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same" },
      { checkpointId: "checkpoint-a", index: 0, sessionId: "same" },
    ]);
    expect(sessions).toEqual([expect.objectContaining({ id: "session:same", checkpointCount: 1 })]);
  });
});
