import { afterEach, describe, expect, test } from "bun:test";
import { fetchSessionTranscript, sessionTranscriptUrl } from "./api";

describe("sessionTranscriptUrl", () => {
  test("builds the session endpoint path from (checkpointId, index)", () => {
    expect(sessionTranscriptUrl("4c79817c4e8d", 0)).toBe(
      "/api/session/4c79817c4e8d/0",
    );
  });

  test("url-encodes the checkpoint id", () => {
    expect(sessionTranscriptUrl("a/b", 2)).toBe("/api/session/a%2Fb/2");
  });
});

describe("fetchSessionTranscript", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("fetches and returns the transcript JSON", async () => {
    const payload = {
      session: { checkpointId: "4c79817c4e8d", index: 0 },
      items: [{ kind: "user", text: "hi" }],
      warnings: [],
    };
    globalThis.fetch = (async (input: string | URL) => {
      expect(String(input)).toBe("/api/session/4c79817c4e8d/0");
      return new Response(JSON.stringify(payload), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const transcript = await fetchSessionTranscript("4c79817c4e8d", 0);
    expect(transcript.session.checkpointId).toBe("4c79817c4e8d");
    expect(transcript.items).toHaveLength(1);
  });

  test("throws on a non-ok response", async () => {
    globalThis.fetch = (async () =>
      new Response("nope", { status: 500 })) as typeof fetch;
    expect(fetchSessionTranscript("x", 0)).rejects.toThrow(/failed/i);
  });
});
