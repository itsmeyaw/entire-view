import { describe, expect, test } from "bun:test";
import type { Session, Transcript } from "@entire-view/lib";
import { chooseCanonicalTranscript, projectSessionMarkers } from "./canonical-session";

const transcript = (checkpointId: string, index: number, createdAt: string, texts: string[]): Transcript => ({
  session: { checkpointId, index, sessionId: "shared", createdAt },
  items: texts.map((text, position) => ({ kind: position % 2 === 0 ? "user" : "assistant", text, ts: `${createdAt.slice(0, 10)}T0${position}:00:00.000Z` })),
  warnings: [],
});

describe("canonical logical Session projection", () => {
  test("selects the fullest transcript, then newest timestamp and stable shard address", () => {
    const selected = chooseCanonicalTranscript([
      transcript("bbbbbbbbbbbb", 0, "2026-01-02T00:00:00.000Z", ["new"]),
      transcript("aaaaaaaaaaaa", 1, "2026-01-01T00:00:00.000Z", ["full", "answer"]),
      transcript("aaaaaaaaaaaa", 0, "2026-01-01T00:00:00.000Z", ["tie", "answer"]),
    ]);

    expect(selected?.session).toMatchObject({ checkpointId: "aaaaaaaaaaaa", index: 0 });
  });

  test("projects known checkpoint boundaries chronologically and retains unknown boundaries as degraded markers", () => {
    const canonical = transcript("aaaaaaaaaaaa", 0, "2026-01-01T00:00:00.000Z", ["start", "answer"]);
    canonical.items[0].ts = "2026-01-01T10:00:00.000Z";
    canonical.items[1].ts = "2026-01-01T11:00:00.000Z";
    const segments: Session[] = [
      { checkpointId: "aaaaaaaaaaaa", index: 0, sessionId: "shared", createdAt: "2026-01-01T10:30:00.000Z" },
      { checkpointId: "bbbbbbbbbbbb", index: 0, sessionId: "shared" },
    ];

    expect(projectSessionMarkers(canonical, segments)).toEqual([
      expect.objectContaining({ kind: "checkpoint", checkpointId: "aaaaaaaaaaaa", afterItem: 0, positioned: true }),
      expect.objectContaining({ kind: "checkpoint", checkpointId: "bbbbbbbbbbbb", afterItem: 2, positioned: false }),
    ]);
  });
});
