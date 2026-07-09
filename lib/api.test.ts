import { afterEach, describe, expect, test } from "bun:test";
import {
  fetchBranchDetail,
  fetchLandingCommit,
  fetchSessionTranscript,
  landingCommitUrl,
  openFileInEditor,
  sessionTranscriptUrl,
} from "./api";
import type { BranchDetail, LandingCommit } from "@/shared/snapshot";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(
  handler: (input: string) => Response,
): { calls: string[] } {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    return Promise.resolve(handler(url));
  }) as typeof fetch;
  return { calls };
}

describe("fetchBranchDetail", () => {
  test("URL-encodes branch names with slashes", async () => {
    const detail: BranchDetail = {
      branch: "feature/x",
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
    };
    const { calls } = stubFetch(
      () => new Response(JSON.stringify(detail), { status: 200 }),
    );

    const result = await fetchBranchDetail("feature/x");

    expect(calls[0]).toBe("/api/branch/feature%2Fx");
    expect(result.branch).toBe("feature/x");
  });

  test("throws on a non-ok response", async () => {
    stubFetch(() => new Response("nope", { status: 500 }));
    await expect(fetchBranchDetail("main")).rejects.toThrow(/500/);
  });
});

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

describe("landingCommitUrl (#6)", () => {
  test("builds the commit endpoint path from the checkpoint id", () => {
    expect(landingCommitUrl("90bb4c56307d")).toBe("/api/commit/90bb4c56307d");
  });

  test("url-encodes the checkpoint id", () => {
    expect(landingCommitUrl("a/b")).toBe("/api/commit/a%2Fb");
  });
});

describe("fetchLandingCommit (#6)", () => {
  test("fetches and returns the landing-commit JSON", async () => {
    const payload: LandingCommit = {
      checkpointId: "90bb4c56307d",
      sha: "a".repeat(40),
      shortSha: "aaaaaaa",
      subject: "feat: land",
      message: "feat: land\n\nEntire-Checkpoint: 90bb4c56307d",
      trailers: { checkpoint: "90bb4c56307d" },
      files: [],
    };
    const { calls } = stubFetch(
      () => new Response(JSON.stringify(payload), { status: 200 }),
    );
    const lc = await fetchLandingCommit("90bb4c56307d");
    expect(calls[0]).toBe("/api/commit/90bb4c56307d");
    expect(lc?.checkpointId).toBe("90bb4c56307d");
  });

  test("returns undefined on a 404 (no landing commit)", async () => {
    stubFetch(() => new Response("nope", { status: 404 }));
    const lc = await fetchLandingCommit("ffffffffffff");
    expect(lc).toBeUndefined();
  });

  test("throws on other non-ok responses", async () => {
    stubFetch(() => new Response("boom", { status: 500 }));
    await expect(fetchLandingCommit("x")).rejects.toThrow(/500/);
  });
});

describe("openFileInEditor (#9)", () => {
  test("POSTs the path as JSON to /api/open-file", async () => {
    let captured: { url: string; init?: RequestInit } | undefined;
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      captured = { url: String(input), init };
      return new Response(JSON.stringify({ ok: true, path: "/abs/CLAUDE.md" }), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    await openFileInEditor("CLAUDE.md");

    expect(captured?.url).toBe("/api/open-file");
    expect(captured?.init?.method).toBe("POST");
    expect(JSON.parse(String(captured?.init?.body))).toEqual({
      path: "CLAUDE.md",
    });
  });

  test("throws on a non-ok response (e.g. rejected path)", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "path is outside the repository" }), {
        status: 400,
      })) as typeof fetch;
    await expect(openFileInEditor("../../etc/passwd")).rejects.toThrow(/400/);
  });
});
