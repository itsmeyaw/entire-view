/**
 * Checkpoint id + metadata parsing (Seam 1 internals).
 *
 * Pure helpers over `entire`'s committed-checkpoint format, kept free of
 * `bun:*`/`node:*` so they are trivially unit-testable. See
 * `entire-cli/docs/architecture/sessions-and-checkpoints.md`.
 *
 * Checkpoint ids come in TWO shapes and readers must accept either
 * (never assume a fixed width):
 *   - legacy 12-hex (e.g. `4c79817c4e8d`) — the git-branch store format,
 *   - 26-char ULID (Crockford base32) — the git-refs store format.
 * The shard path is ALWAYS `id[:2]/id[2:]` regardless of shape.
 */

import type { CheckpointSummary, TokenUsage } from "@/shared/snapshot";

/** Length of a legacy hex checkpoint id. */
const HEX_ID_LENGTH = 12;
/** Length of a ULID checkpoint id. */
const ULID_LENGTH = 26;
/** Display slice length for a ULID short id (leading, for badges only). */
const ULID_SHORT_LENGTH = 12;

const HEX_RE = /^[0-9a-f]+$/i;
// Crockford base32 alphabet excludes I, L, O, U.
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]+$/i;

/**
 * True when `value` is a well-formed checkpoint id — either a 12-hex string or
 * a 26-char ULID. Used to filter shard directory names on the checkpoints
 * branch so stray/partial entries never crash lane discovery.
 */
export function isCheckpointId(value: string): boolean {
  if (value.length === HEX_ID_LENGTH) return HEX_RE.test(value);
  if (value.length === ULID_LENGTH) return ULID_RE.test(value);
  return false;
}

/**
 * The sharded tree path for a checkpoint id on `entire/checkpoints/v1`:
 * `id[:2]/id[2:]`. Applies uniformly to both id shapes.
 */
export function shardPath(id: string): string {
  return `${id.slice(0, 2)}/${id.slice(2)}`;
}

/**
 * A display-safe short id. Hex ids are already short and returned unchanged;
 * ULIDs are truncated to a leading slice FOR DISPLAY ONLY (the full id stays
 * authoritative — ULID prefixes are ambiguous, so never use this for lookups).
 */
export function shortCheckpointId(id: string): string {
  if (id.length <= ULID_SHORT_LENGTH) return id;
  return id.slice(0, ULID_SHORT_LENGTH);
}

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Coerce a JSON number field to a finite number, defaulting to 0. */
function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Parse an `entire` `token_usage` object (snake_case) into our `TokenUsage`
 * (camelCase). Returns undefined when the shape is not an object, so a
 * malformed block degrades soft rather than corrupting the summary.
 */
function parseTokenUsage(value: unknown): TokenUsage | undefined {
  if (!isRecord(value)) return undefined;
  return {
    inputTokens: num(value.input_tokens),
    cacheCreationTokens: num(value.cache_creation_tokens),
    cacheReadTokens: num(value.cache_read_tokens),
    outputTokens: num(value.output_tokens),
    apiCallCount: num(value.api_call_count),
  };
}

/**
 * Parse a dir-level `metadata.json` (`CheckpointSummary`) blob into our
 * trimmed {@link CheckpointSummary}. Fail-soft: returns `undefined` only when
 * the JSON itself is unparseable; a valid-JSON-but-partial object still yields
 * a summary (falling back to `shardId` for the id). `createdAt` is not present
 * at this level — the caller fills it from session metadata.
 *
 * @param raw the raw file contents.
 * @param shardId the id derived from the shard path, used as the id fallback.
 */
export function parseCheckpointSummary(
  raw: string,
  shardId: string,
): CheckpointSummary | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;

  const id =
    typeof parsed.checkpoint_id === "string" && parsed.checkpoint_id.length > 0
      ? parsed.checkpoint_id
      : shardId;

  const summary: CheckpointSummary = { id, shortId: shortCheckpointId(id) };

  if (typeof parsed.strategy === "string") summary.strategy = parsed.strategy;
  if (typeof parsed.cli_version === "string") {
    summary.cliVersion = parsed.cli_version;
  }
  const tokenUsage = parseTokenUsage(parsed.token_usage);
  if (tokenUsage) summary.tokenUsage = tokenUsage;

  return summary;
}
