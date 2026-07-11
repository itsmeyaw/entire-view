import { describe, expect, test } from "bun:test";
import {
  isCheckpointId,
  shardPath,
  shortCheckpointId,
  parseCheckpointSummary,
} from "./checkpoint";

describe("isCheckpointId", () => {
  test("accepts a legacy 12-hex id", () => {
    expect(isCheckpointId("4c79817c4e8d")).toBe(true);
  });

  test("accepts a 26-char ULID (Crockford base32)", () => {
    expect(isCheckpointId("01KVBJCWYA4YW6J5M9GP655HZN")).toBe(true);
  });

  test("rejects strings of other lengths / invalid chars", () => {
    expect(isCheckpointId("")).toBe(false);
    expect(isCheckpointId("abc")).toBe(false);
    expect(isCheckpointId("zzzz")).toBe(false);
    expect(isCheckpointId("4c79817c4e8")).toBe(false); // 11 hex
    expect(isCheckpointId("g".repeat(12))).toBe(false); // non-hex
  });
});

describe("shardPath", () => {
  test("splits a 12-hex id as id[:2]/id[2:]", () => {
    expect(shardPath("4c79817c4e8d")).toBe("4c/79817c4e8d");
  });

  test("splits a ULID the same way (always [:2]/[2:])", () => {
    expect(shardPath("01KVBJCWYA4YW6J5M9GP655HZN")).toBe(
      "01/KVBJCWYA4YW6J5M9GP655HZN",
    );
  });
});

describe("shortCheckpointId", () => {
  test("returns a 12-hex id unchanged", () => {
    expect(shortCheckpointId("4c79817c4e8d")).toBe("4c79817c4e8d");
  });

  test("truncates a ULID to a leading display slice", () => {
    const short = shortCheckpointId("01KVBJCWYA4YW6J5M9GP655HZN");
    expect(short.length).toBeLessThan(26);
    expect("01KVBJCWYA4YW6J5M9GP655HZN".startsWith(short)).toBe(true);
  });
});

describe("parseCheckpointSummary", () => {
  test("parses id, strategy, cliVersion and token usage from dir metadata", () => {
    const raw = JSON.stringify({
      cli_version: "0.8.42",
      checkpoint_id: "4c79817c4e8d",
      strategy: "import",
      token_usage: {
        input_tokens: 10,
        cache_creation_tokens: 2,
        cache_read_tokens: 3,
        output_tokens: 5,
        api_call_count: 1,
      },
    });

    const summary = parseCheckpointSummary(raw, "4c79817c4e8d");

    expect(summary).not.toBeUndefined();
    expect(summary?.id).toBe("4c79817c4e8d");
    expect(summary?.strategy).toBe("import");
    expect(summary?.cliVersion).toBe("0.8.42");
    expect(summary?.tokenUsage).toEqual({
      inputTokens: 10,
      cacheCreationTokens: 2,
      cacheReadTokens: 3,
      outputTokens: 5,
      apiCallCount: 1,
    });
  });

  test("falls back to the shard id when checkpoint_id is missing", () => {
    const summary = parseCheckpointSummary("{}", "4c79817c4e8d");
    expect(summary?.id).toBe("4c79817c4e8d");
  });

  test("returns undefined on unparseable JSON (fail-soft)", () => {
    expect(parseCheckpointSummary("{not json", "4c79817c4e8d")).toBeUndefined();
  });

  test("degrades soft when token_usage is malformed, keeping the id", () => {
    const raw = JSON.stringify({
      checkpoint_id: "4c79817c4e8d",
      token_usage: "not-an-object",
    });
    const summary = parseCheckpointSummary(raw, "4c79817c4e8d");
    expect(summary?.id).toBe("4c79817c4e8d");
    expect(summary?.tokenUsage).toBeUndefined();
  });
});
