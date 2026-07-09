import { afterEach, describe, expect, test } from "bun:test";
import { fetchBranchDetail } from "./api";
import type { BranchDetail } from "@/shared/snapshot";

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
