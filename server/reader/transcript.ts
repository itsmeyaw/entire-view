/**
 * Transcript parsing + chunk reassembly (Seam 1 internals, #5).
 *
 * Pure helpers over `entire`'s committed transcript format, kept free of
 * `bun:*`/`node:*` so they are trivially unit-testable. The git/tree I/O that
 * FEEDS these functions lives in `sessions.ts`.
 *
 * Two on-disk transcript shapes exist per session shard (see
 * `entire-cli/docs/architecture/sessions-and-checkpoints.md`):
 *   - `transcript.jsonl` — the compacted transcript. Lines look like
 *     `{"v":1,"type":"user"|"assistant"|...,"ts":"ISO","content":[...]}`.
 *     This checkpoint's slice begins at `compact_transcript_start` (a line
 *     offset in compact-output coordinates); a nil/absent marker is a legacy
 *     delta-only file read from line 0.
 *   - `full.jsonl` — the raw agent transcript, possibly CHUNKED as
 *     `full.jsonl`, `full.jsonl.001`, … Lines carry `message.content[]` plus
 *     raw control lines (`last-prompt`, `mode`, `permission-mode`,
 *     `queue-operation`) which are not conversation turns.
 *
 * `parseTranscript` accepts EITHER shape line-by-line and is FAIL-SOFT: an
 * unparseable or unrecognized line becomes an `unknown` item plus a warning —
 * it never throws, so a format drift degrades one row instead of the whole
 * transcript.
 */

import type {
  TranscriptItem,
  ToolCallTranscriptItem,
} from "@/shared/snapshot";

/** One transcript chunk file: its name and raw text content. */
export interface TranscriptChunk {
  /** File name, e.g. "full.jsonl", "full.jsonl.001". */
  name: string;
  /** Raw file contents. */
  content: string;
}

/** Options for {@link parseTranscript}. */
export interface ParseTranscriptOptions {
  /**
   * `compact_transcript_start`: a line offset into the (compacted) transcript
   * marking where this checkpoint's slice begins. Absent/undefined => legacy,
   * read from line 0. Negative values are clamped to 0; overshoot yields no
   * items (never throws).
   */
  compactStart?: number;
}

/** Result of parsing a transcript stream. */
export interface ParseTranscriptResult {
  items: TranscriptItem[];
  warnings: string[];
}

/** The trailing numeric index of a chunk name, or 0 for the base `full.jsonl`. */
function chunkOrder(name: string): number {
  const match = /\.(\d+)$/.exec(name);
  return match ? Number.parseInt(match[1], 10) : 0;
}

/**
 * Reassemble a possibly-chunked transcript into one stream. Chunks are ordered
 * by their trailing numeric suffix (`full.jsonl` = 0, `full.jsonl.001` = 1, …)
 * and concatenated verbatim. Input order does not matter.
 */
export function reassembleChunks(chunks: TranscriptChunk[]): string {
  return [...chunks]
    .sort((a, b) => chunkOrder(a.name) - chunkOrder(b.name))
    .map((c) => c.content)
    .join("");
}

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Raw control-line types in `full.jsonl` that are not conversation turns. */
const CONTROL_TYPES = new Set([
  "last-prompt",
  "mode",
  "permission-mode",
  "queue-operation",
]);

/** Extract an ISO timestamp from either the compact (`ts`) or raw (`timestamp`) shape. */
function extractTs(line: Record<string, unknown>): string | undefined {
  if (typeof line.ts === "string") return line.ts;
  if (typeof line.timestamp === "string") return line.timestamp;
  return undefined;
}

/**
 * The content blocks for a line, from either shape: compact lines carry a
 * top-level `content[]`; raw `full.jsonl` lines nest it under `message.content`.
 */
function extractContentBlocks(line: Record<string, unknown>): unknown[] {
  if (Array.isArray(line.content)) return line.content;
  if (isRecord(line.message) && Array.isArray(line.message.content)) {
    return line.message.content;
  }
  return [];
}

/** Concatenate the text of the plain text blocks (both `{text}` and `{type:"text",text}`). */
function collectText(blocks: unknown[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (!isRecord(block)) continue;
    const type = block.type;
    const isTextBlock =
      type === "text" || (type === undefined && typeof block.text === "string");
    if (isTextBlock && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("");
}

/** Pretty-print a value to JSON, tolerating cycles/errors by falling back to String(). */
function toJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** A short, single-line summary for a collapsed tool-call row (best-effort). */
function summarizeTool(name: string, input: unknown): string {
  if (isRecord(input)) {
    const candidateKeys = ["command", "description", "file_path", "path", "pattern", "query", "url"];
    for (const key of candidateKeys) {
      const v = input[key];
      if (typeof v === "string" && v.length > 0) {
        const oneLine = v.replace(/\s+/g, " ").trim();
        return oneLine.length > 80 ? `${oneLine.slice(0, 80)}…` : oneLine;
      }
    }
  }
  return name;
}

/** Build a tool-call item from a `tool_use` content block. */
function toolCallFromBlock(
  block: Record<string, unknown>,
  ts: string | undefined,
): ToolCallTranscriptItem {
  const name = typeof block.name === "string" ? block.name : "tool";
  const item: ToolCallTranscriptItem = {
    kind: "tool-call",
    name,
    summary: summarizeTool(name, block.input),
  };
  if (typeof block.id === "string") item.toolUseId = block.id;
  if (block.input !== undefined) item.argsJson = toJson(block.input);
  if (block.result !== undefined && block.result !== null) {
    item.resultJson = toJson(block.result);
  }
  if (ts !== undefined) item.ts = ts;
  return item;
}

/**
 * Parse ONE transcript line into zero or more ordered items. Assistant lines
 * may yield an assistant prose item followed by one tool-call item per
 * `tool_use` block, preserving order. Returns `undefined` for control lines
 * (skipped) and pushes any soft-degradation onto `warnings`.
 */
function parseLine(
  raw: string,
  warnings: string[],
): TranscriptItem[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnings.push(`transcript: unparseable line skipped as unknown`);
    return [{ kind: "unknown", raw }];
  }
  if (!isRecord(parsed)) {
    return [{ kind: "unknown", raw }];
  }

  const type = parsed.type;
  if (typeof type === "string" && CONTROL_TYPES.has(type)) return undefined;

  const ts = extractTs(parsed);
  const blocks = extractContentBlocks(parsed);

  if (type === "user") {
    const item: TranscriptItem = { kind: "user", text: collectText(blocks) };
    if (ts !== undefined) item.ts = ts;
    return [item];
  }

  if (type === "assistant") {
    const items: TranscriptItem[] = [];
    const text = collectText(blocks);
    if (text.length > 0) {
      const prose: TranscriptItem = { kind: "assistant", text };
      if (ts !== undefined) prose.ts = ts;
      items.push(prose);
    }
    for (const block of blocks) {
      if (isRecord(block) && block.type === "tool_use") {
        items.push(toolCallFromBlock(block, ts));
      }
    }
    // An assistant line with neither text nor tool calls still shows as empty
    // prose so ordering/timestamps are preserved.
    if (items.length === 0) {
      const prose: TranscriptItem = { kind: "assistant", text: "" };
      if (ts !== undefined) prose.ts = ts;
      items.push(prose);
    }
    return items;
  }

  // Recognized JSON but an unfamiliar/newer type: preserve fail-soft.
  return [{ kind: "unknown", raw }];
}

/**
 * Parse a (reassembled) transcript stream into ordered chat-style items.
 * Honors `compactStart` (clamped, never throws) and tolerates its absence.
 * Fail-soft per line: nothing here rejects.
 */
export function parseTranscript(
  content: string,
  options: ParseTranscriptOptions = {},
): ParseTranscriptResult {
  const warnings: string[] = [];
  const allLines = content.split("\n");

  const start =
    options.compactStart !== undefined && options.compactStart > 0
      ? options.compactStart
      : 0;

  const items: TranscriptItem[] = [];
  for (let i = start; i < allLines.length; i++) {
    const raw = allLines[i];
    if (raw.trim().length === 0) continue;
    const parsed = parseLine(raw, warnings);
    if (parsed) items.push(...parsed);
  }

  return { items, warnings };
}
