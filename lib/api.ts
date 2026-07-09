/**
 * Frontend API client for the entire-view server (Seam 2 consumer).
 *
 * Thin wrapper over `fetch`. Kept separate from the components so it can be
 * swapped/mocked in tests (the Dashboard takes a `fetchSnapshot` prop).
 */

import type { DomainSnapshot, Transcript } from "@/shared/snapshot";

/** Fetch the current domain snapshot from `GET /api/snapshot`. */
export async function fetchSnapshot(): Promise<DomainSnapshot> {
  const res = await fetch("/api/snapshot");
  if (!res.ok) {
    throw new Error(`snapshot request failed: ${res.status}`);
  }
  return (await res.json()) as DomainSnapshot;
}

/**
 * The API path for a session transcript, addressed by (checkpointId, index).
 * The checkpoint id is URL-encoded so ids containing `/` (none today, but safe)
 * never break the route.
 */
export function sessionTranscriptUrl(
  checkpointId: string,
  index: number,
): string {
  return `/api/session/${encodeURIComponent(checkpointId)}/${index}`;
}

/**
 * Fetch a session's chat-style {@link Transcript} from
 * `GET /api/session/:checkpointId/:index`. The server is fail-soft, so a
 * missing/unparseable session resolves to an empty transcript with warnings
 * (still a 200); only transport/HTTP errors reject.
 */
export async function fetchSessionTranscript(
  checkpointId: string,
  index: number,
): Promise<Transcript> {
  const res = await fetch(sessionTranscriptUrl(checkpointId, index));
  if (!res.ok) {
    throw new Error(`session transcript request failed: ${res.status}`);
  }
  return (await res.json()) as Transcript;
}
