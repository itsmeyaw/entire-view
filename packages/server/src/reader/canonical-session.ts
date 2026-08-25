import type { CanonicalSession, Session, SessionTimelineMarker, Transcript } from "@entire-view/lib";
import { readLogicalSessions } from "./project-sessions";
import { readSessionTranscript } from "./sessions";
import { readLandingCommit } from "./git-context";

function timestamp(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(parsed) ? -Infinity : parsed;
}

function itemTimestamp(item: Transcript["items"][number]): number {
  return "ts" in item ? timestamp(item.ts) : -Infinity;
}

/**
 * Select a single self-contained checkpoint snapshot. Full transcripts are
 * deliberately never concatenated: more parsed timeline content wins, followed
 * by newest recorded start time and the immutable checkpoint shard address.
 */
export function chooseCanonicalTranscript(candidates: Transcript[]): Transcript | undefined {
  return [...candidates].sort((a, b) =>
    b.items.length - a.items.length
    || timestamp(b.session.createdAt) - timestamp(a.session.createdAt)
    || a.session.checkpointId.localeCompare(b.session.checkpointId)
    || a.session.index - b.session.index,
  )[0];
}

/** Project checkpoint boundaries at known timestamps, preserving unknown ones visibly. */
export function projectSessionMarkers(canonical: Transcript, segments: Session[]): SessionTimelineMarker[] {
  const items = canonical.items;
  const unique = new Map<string, Session>();
  for (const segment of segments) unique.set(segment.checkpointId, segment);
  return [...unique.values()].sort((a, b) => a.checkpointId.localeCompare(b.checkpointId)).map((segment) => {
    const boundary = timestamp(segment.createdAt);
    const known = boundary !== -Infinity && items.some((item) => itemTimestamp(item) !== -Infinity);
    let afterItem = items.length;
    if (known) {
      afterItem = 0;
      for (const [index, item] of items.entries()) {
        if (itemTimestamp(item) <= boundary) afterItem = index + 1;
      }
    }
    return {
      kind: "checkpoint",
      checkpointId: segment.checkpointId,
      afterItem,
      positioned: known,
      label: known ? `Checkpoint ${segment.checkpointId}` : `Checkpoint ${segment.checkpointId} (position unavailable)`,
    };
  });
}

/** Read an independently inspectable committed logical Session by its exact raw ID. */
export async function readCanonicalSession(repoRoot: string, sessionId: string): Promise<CanonicalSession | undefined> {
  const result = await readLogicalSessions(repoRoot, 10_000);
  // A committed Session can still be live; its persisted segments remain the
  // canonical detail while the event stream refreshes this route as it lands.
  const logical = result.sessions.find((session) => session.sessionId === sessionId);
  if (!logical || logical.segments.length === 0) return undefined;
  const candidates = await Promise.all(logical.segments.map((segment) => readSessionTranscript(repoRoot, segment.checkpointId, segment.index)));
  const transcript = chooseCanonicalTranscript(candidates);
  if (!transcript) return undefined;
  const warnings = [...new Set([...result.warnings, ...candidates.flatMap((candidate) => candidate.warnings)])];
  const checkpointMarkers = projectSessionMarkers(transcript, logical.segments);
  const landings = await Promise.all([...new Set(logical.segments.map((segment) => segment.checkpointId))].map(async (checkpointId) => ({ checkpointId, landing: await readLandingCommit(repoRoot, checkpointId) })));
  const markers = [...checkpointMarkers, ...landings.flatMap(({ checkpointId, landing }) => {
    if (!landing) return [];
    const checkpoint = checkpointMarkers.find((marker) => marker.checkpointId === checkpointId);
    return [{ kind: "landing-commit" as const, checkpointId, afterItem: checkpoint?.afterItem ?? transcript.items.length, positioned: checkpoint?.positioned ?? false, label: `Landing commit ${landing.shortSha}` }];
  })].sort((a, b) => a.afterItem - b.afterItem || a.kind.localeCompare(b.kind) || a.checkpointId.localeCompare(b.checkpointId));
  return {
    sessionId,
    title: logical.title,
    transcript,
    markers,
    checkpointCount: logical.checkpointCount,
    agents: [...new Set(logical.segments.flatMap((segment) => segment.agent ? [segment.agent] : []))].sort(),
    models: [...new Set(logical.segments.flatMap((segment) => segment.model ? [segment.model] : []))].sort(),
    warnings,
  };
}
