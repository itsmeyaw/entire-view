import { describe, expect, test } from "bun:test";
import {
  parseTranscript,
  reassembleChunks,
  type TranscriptChunk,
} from "./transcript";
import type { ToolCallTranscriptItem } from "@/shared/snapshot";

describe("reassembleChunks", () => {
  test("orders full.jsonl then full.jsonl.001, .002 regardless of input order", () => {
    const chunks: TranscriptChunk[] = [
      { name: "full.jsonl.002", content: "c2\n" },
      { name: "full.jsonl", content: "c0\n" },
      { name: "full.jsonl.001", content: "c1\n" },
    ];
    expect(reassembleChunks(chunks)).toBe("c0\nc1\nc2\n");
  });

  test("returns the single chunk unchanged when there is no split", () => {
    const chunks: TranscriptChunk[] = [{ name: "full.jsonl", content: "only" }];
    expect(reassembleChunks(chunks)).toBe("only");
  });

  test("joins chunks across a newline boundary without losing lines", () => {
    // Reassembly is byte-concatenation in numeric order; a chunk boundary that
    // falls mid-stream must not drop or merge lines when the parts already end
    // with a newline.
    const chunks: TranscriptChunk[] = [
      { name: "full.jsonl", content: '{"type":"user","content":[]}\n' },
      { name: "full.jsonl.001", content: '{"type":"assistant","content":[]}\n' },
    ];
    const joined = reassembleChunks(chunks);
    expect(joined.split("\n").filter((l) => l.length > 0).length).toBe(2);
  });
});

describe("parseTranscript — compact transcript.jsonl shape", () => {
  test("parses a user line into an ordered user item with text and ts", () => {
    const content = JSON.stringify({
      v: 1,
      type: "user",
      ts: "2026-07-09T12:33:37.494Z",
      content: [{ id: "p1", text: "hello there" }],
    });
    const { items, warnings } = parseTranscript(content);
    expect(warnings).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "hello there",
      ts: "2026-07-09T12:33:37.494Z",
    });
  });

  test("parses an assistant line with text into an assistant item", () => {
    const content = JSON.stringify({
      v: 1,
      type: "assistant",
      ts: "2026-07-09T20:00:00.000Z",
      content: [{ type: "text", text: "I'll explore the codebase." }],
    });
    const { items } = parseTranscript(content);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "assistant",
      text: "I'll explore the codebase.",
    });
  });

  test("splits a tool_use block out of an assistant line into a tool-call item with args and result", () => {
    const content = JSON.stringify({
      v: 1,
      type: "assistant",
      content: [
        { type: "text", text: "Reading the README." },
        {
          type: "tool_use",
          id: "toolu_123",
          name: "Bash",
          input: { command: "cat README.md", description: "Read README" },
          result: { output: "# Title\nbody", status: "success" },
        },
      ],
    });
    const { items } = parseTranscript(content);
    // assistant prose + a separate tool-call row, in order.
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "assistant", text: "Reading the README." });

    const tool = items[1] as ToolCallTranscriptItem;
    expect(tool.kind).toBe("tool-call");
    expect(tool.name).toBe("Bash");
    expect(tool.toolUseId).toBe("toolu_123");
    // args + result are pre-serialized JSON strings.
    expect(tool.argsJson).toContain("cat README.md");
    expect(tool.resultJson).toContain("# Title");
    // a short collapsed summary is derived (non-empty).
    expect(tool.summary && tool.summary.length).toBeGreaterThan(0);
  });

  test("tolerates a tool_use with no result yet (live/partial)", () => {
    const content = JSON.stringify({
      v: 1,
      type: "assistant",
      content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "a.ts" } }],
    });
    const { items, warnings } = parseTranscript(content);
    expect(warnings).toEqual([]);
    const tool = items[0] as ToolCallTranscriptItem;
    expect(tool.kind).toBe("tool-call");
    expect(tool.name).toBe("Write");
    expect(tool.resultJson).toBeUndefined();
  });

  test("skips raw control lines (last-prompt, mode, permission-mode, queue-operation)", () => {
    const content = [
      JSON.stringify({ type: "last-prompt", leafUuid: "x", sessionId: "s" }),
      JSON.stringify({ type: "mode", mode: "normal", sessionId: "s" }),
      JSON.stringify({ type: "permission-mode", permissionMode: "bypassPermissions" }),
      JSON.stringify({ type: "queue-operation", operation: "dequeue" }),
      JSON.stringify({ v: 1, type: "user", content: [{ id: "p", text: "hi" }] }),
    ].join("\n");
    const { items, warnings } = parseTranscript(content);
    expect(warnings).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("user");
  });

  test("blank lines are ignored", () => {
    const content = `\n\n${JSON.stringify({ v: 1, type: "user", content: [{ id: "p", text: "hi" }] })}\n\n`;
    const { items } = parseTranscript(content);
    expect(items).toHaveLength(1);
  });

  test("fail-soft: an unparseable line becomes an unknown item + a warning, never throws", () => {
    const content = [
      "{ this is not json",
      JSON.stringify({ v: 1, type: "user", content: [{ id: "p", text: "hi" }] }),
    ].join("\n");
    const { items, warnings } = parseTranscript(content);
    expect(warnings.length).toBeGreaterThan(0);
    // the good line still parses; the bad one is preserved as unknown.
    const kinds = items.map((i) => i.kind);
    expect(kinds).toContain("unknown");
    expect(kinds).toContain("user");
  });

  test("fail-soft: a recognized JSON line with an unknown type becomes an unknown item", () => {
    const content = JSON.stringify({ v: 1, type: "brand-new-thing", content: [] });
    const { items } = parseTranscript(content);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("unknown");
  });
});

describe("parseTranscript — compact_transcript_start offset", () => {
  test("slices leading lines when a compact offset is given", () => {
    const lines = [
      JSON.stringify({ v: 1, type: "user", content: [{ id: "a", text: "old-1" }] }),
      JSON.stringify({ v: 1, type: "user", content: [{ id: "b", text: "old-2" }] }),
      JSON.stringify({ v: 1, type: "user", content: [{ id: "c", text: "keep-me" }] }),
    ].join("\n");
    const { items } = parseTranscript(lines, { compactStart: 2 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "user", text: "keep-me" });
  });

  test("tolerates an absent offset (legacy) by reading from line 0", () => {
    const lines = [
      JSON.stringify({ v: 1, type: "user", content: [{ id: "a", text: "1" }] }),
      JSON.stringify({ v: 1, type: "user", content: [{ id: "b", text: "2" }] }),
    ].join("\n");
    expect(parseTranscript(lines).items).toHaveLength(2);
    expect(parseTranscript(lines, {}).items).toHaveLength(2);
  });

  test("clamps an out-of-range offset instead of throwing", () => {
    const lines = JSON.stringify({ v: 1, type: "user", content: [{ id: "a", text: "1" }] });
    expect(parseTranscript(lines, { compactStart: 999 }).items).toHaveLength(0);
    expect(parseTranscript(lines, { compactStart: -5 }).items).toHaveLength(1);
  });
});

describe("parseTranscript — raw full.jsonl shape (fallback source)", () => {
  test("parses a raw user message (message.content) into a user item", () => {
    const content = JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "[interrupted]" }] },
      uuid: "u1",
      timestamp: "2026-07-09T12:33:37.494Z",
    });
    const { items } = parseTranscript(content);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "user", text: "[interrupted]" });
  });

  test("parses a raw assistant message with a tool_use block", () => {
    const content = JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "running a command" },
          { type: "tool_use", id: "tu9", name: "Bash", input: { command: "ls" } },
        ],
      },
      timestamp: "2026-07-09T20:00:00Z",
    });
    const { items } = parseTranscript(content);
    expect(items.map((i) => i.kind)).toEqual(["assistant", "tool-call"]);
    expect((items[1] as ToolCallTranscriptItem).name).toBe("Bash");
  });
});
