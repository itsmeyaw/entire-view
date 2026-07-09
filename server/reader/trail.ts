/**
 * Trail reader (Seam 1 internals) — #8.
 *
 * A "Trail" is a per-branch, PR-like object carrying runner outputs (summary,
 * risk assessment, review findings, security notes) — see the CONTEXT.md
 * "Trail" glossary entry. Trails are fundamentally an entire *remote/API*
 * object (`entire trail ...`, `api.TrailResource`), but per ADR-0001
 * entire-view reads entire's data DIRECTLY from git/`.git` rather than shelling
 * out. The one place a per-branch trail can live on disk with the same
 * read-only git mechanism the rest of the reader already uses is a file on the
 * committed `entire/checkpoints/v1` branch, keyed by branch name:
 *
 *     entire/checkpoints/v1 : trails/<branch>.json
 *
 * (The live `.git/entire-sessions/<uuid>.trail-scope.json` files are SCOPE/
 * enablement config — forge/owner/repo/api_base — NOT the trail object with
 * summary/risk/review/security, so they are intentionally not read here.)
 *
 * This is a best-effort, fail-soft reader: it looks in the documented location,
 * parses into a structured {@link Trail}, and degrades soft — if the file is
 * absent it returns `undefined` with NO warning (absent is the common, expected
 * case), and if the file exists but is unparseable / carries no recognizable
 * trail fields it returns `undefined` WITH a warning. It NEVER throws for
 * format problems. See docs/adr/0001-read-entire-data-directly.md.
 */

import type { Trail, TrailReviewFinding } from "@/shared/snapshot";
import { runGit } from "./discovery";

/** The internal branch holding committed checkpoint + trail data. */
const CHECKPOINTS_BRANCH = "entire/checkpoints/v1";

/** Narrow an unknown value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Coerce a value to a non-empty trimmed string, or undefined. */
function str(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Pick the first defined string among several candidate keys, so we tolerate
 * minor field-name drift (e.g. `summary` vs `body`, `risk` vs `risk_level`).
 */
function pickStr(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = str(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** Parse a risk field that may be a plain string or a nested object. */
function parseRisk(value: unknown): string | undefined {
  const direct = str(value);
  if (direct !== undefined) return direct;
  if (isRecord(value)) {
    return pickStr(value, ["level", "risk", "rating", "label"]);
  }
  return undefined;
}

/** Parse a single review finding, tolerating snake_case / camelCase keys. */
function parseFinding(value: unknown): TrailReviewFinding | undefined {
  if (!isRecord(value)) return undefined;
  const finding: TrailReviewFinding = {};
  const title = pickStr(value, ["title", "headline"]);
  if (title !== undefined) finding.title = title;
  const body = pickStr(value, ["body", "message", "description"]);
  if (body !== undefined) finding.body = body;
  const severity = pickStr(value, ["severity", "level"]);
  if (severity !== undefined) finding.severity = severity;
  if (typeof value.confidence === "number" && Number.isFinite(value.confidence)) {
    finding.confidence = value.confidence;
  }
  const filePath = pickStr(value, ["file_path", "filePath", "path", "file"]);
  if (filePath !== undefined) finding.filePath = filePath;
  // Drop empty findings (nothing recognized) so noise doesn't leak through.
  return Object.keys(finding).length > 0 ? finding : undefined;
}

/** Parse the review-findings array from any of several candidate keys. */
function parseFindings(
  record: Record<string, unknown>,
): TrailReviewFinding[] | undefined {
  const raw =
    record.review_findings ?? record.reviewFindings ?? record.findings;
  if (!Array.isArray(raw)) return undefined;
  const findings = raw
    .map(parseFinding)
    .filter((f): f is TrailReviewFinding => f !== undefined);
  return findings.length > 0 ? findings : undefined;
}

/** Parse a string-array field (e.g. security notes) from candidate keys. */
function parseStringArray(
  record: Record<string, unknown>,
  keys: string[],
): string[] | undefined {
  for (const key of keys) {
    const raw = record[key];
    if (Array.isArray(raw)) {
      const items = raw
        .map(str)
        .filter((s): s is string => s !== undefined);
      if (items.length > 0) return items;
    }
  }
  return undefined;
}

/**
 * Parse a raw trail-file blob into a structured {@link Trail}. Returns
 * `undefined` when the JSON is unparseable OR when no recognizable trail field
 * is present (an "alien" shape), so the caller can warn and omit the section.
 */
export function parseTrail(raw: string): Trail | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;

  const trail: Trail = { raw: parsed };
  const title = pickStr(parsed, ["title", "name"]);
  if (title !== undefined) trail.title = title;
  const summary = pickStr(parsed, ["summary", "body", "description"]);
  if (summary !== undefined) trail.summary = summary;
  const status = pickStr(parsed, ["status", "phase", "state"]);
  if (status !== undefined) trail.status = status;
  const risk = parseRisk(
    parsed.risk ?? parsed.risk_assessment ?? parsed.riskAssessment,
  );
  if (risk !== undefined) trail.risk = risk;
  const reviewFindings = parseFindings(parsed);
  if (reviewFindings !== undefined) trail.reviewFindings = reviewFindings;
  const securityNotes = parseStringArray(parsed, [
    "security_notes",
    "securityNotes",
    "security",
  ]);
  if (securityNotes !== undefined) trail.securityNotes = securityNotes;

  // If nothing recognizable was extracted, treat the shape as unfamiliar and
  // degrade soft rather than surfacing an empty (raw-only) trail.
  const recognized =
    trail.title !== undefined ||
    trail.summary !== undefined ||
    trail.status !== undefined ||
    trail.risk !== undefined ||
    trail.reviewFindings !== undefined ||
    trail.securityNotes !== undefined;
  return recognized ? trail : undefined;
}

/**
 * Read the {@link Trail} for `branch`, best-effort, from
 * `entire/checkpoints/v1:trails/<branch>.json`. Read-only and fail-soft:
 *   - file absent → `undefined`, NO warning (the common case),
 *   - file present but unparseable / unrecognized → `undefined` + a warning,
 *   - never throws for format problems.
 *
 * @param warn optional sink for soft-degradation messages.
 */
export async function readTrail(
  repoRoot: string,
  branch: string,
  warn?: (message: string) => void,
): Promise<Trail | undefined> {
  const res = await runGit(repoRoot, [
    "show",
    `${CHECKPOINTS_BRANCH}:trails/${branch}.json`,
  ]);
  // Absent trail file (or no checkpoints branch) is the common, expected case:
  // omit the section silently.
  if (!res.ok) return undefined;

  const trail = parseTrail(res.stdout);
  if (!trail) {
    warn?.(
      `branch "${branch}": trail data present but unparseable or in an unrecognized format on ${CHECKPOINTS_BRANCH}`,
    );
    return undefined;
  }
  return trail;
}
