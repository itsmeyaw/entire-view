/**
 * SSE client for real-time snapshot updates (#7 live, Seam 2 consumer).
 *
 * Subscribes to `GET /api/events` (see the SSE event contract documented on
 * `startEventStream` in `server/server.ts`) via the browser `EventSource` and
 * forwards each `event: snapshot` frame — a full {@link DomainSnapshot} — to
 * `onSnapshot`. The server pushes a fresh snapshot on connect and after every
 * detected change (live session write, checkpoints-ref move, HEAD move), so the
 * client simply replaces its snapshot state each time.
 *
 * RECONNECT: the browser `EventSource` auto-reconnects on drop; we surface the
 * transitions via `onStatus` ("connecting"/"connected"/"reconnecting") so the
 * UI can show a small connection indicator. On reconnect the server re-sends a
 * fresh snapshot, so no client-side cursor/replay is needed.
 *
 * TESTABILITY / SSR-SAFETY: `EventSourceImpl` is injectable (tests pass a fake)
 * and defaults to the global `EventSource`. When no implementation is available
 * (SSR, jsdom without EventSource, or an explicit override), `subscribe`
 * returns a no-op handle so callers never crash — this is also how the Dashboard
 * tests, which drive a static `fetchSnapshot`, avoid opening a live stream.
 */

import type { DomainSnapshot } from "@/shared/snapshot";

/** Connection status surfaced to the UI. */
export type SnapshotStreamStatus = "connecting" | "connected" | "reconnecting";

/** Options for {@link subscribeToSnapshots}. */
export interface SubscribeToSnapshotsOptions {
  /** SSE endpoint. Defaults to `/api/events`. */
  url?: string;
  /** Called with each fresh snapshot pushed by the server. */
  onSnapshot: (snapshot: DomainSnapshot) => void;
  /** Called on connection-state transitions (for a connection indicator). */
  onStatus?: (status: SnapshotStreamStatus) => void;
  /**
   * EventSource implementation. Defaults to the global `EventSource` when
   * present. Pass `undefined` to explicitly disable (returns a no-op handle);
   * inject a fake in tests.
   */
  EventSourceImpl?: typeof EventSource;
}

/** A live subscription handle. */
export interface SnapshotStreamHandle {
  /** Close the stream and detach listeners. Idempotent. */
  close(): void;
}

/** The default SSE endpoint the server exposes. */
export const EVENTS_URL = "/api/events";

/**
 * Open an SSE subscription to the snapshot stream. Returns a handle whose
 * `close()` tears the connection down. Safe to call when no EventSource exists
 * (returns a no-op handle).
 */
export function subscribeToSnapshots(
  options: SubscribeToSnapshotsOptions,
): SnapshotStreamHandle {
  const {
    url = EVENTS_URL,
    onSnapshot,
    onStatus,
    EventSourceImpl = typeof EventSource !== "undefined"
      ? EventSource
      : undefined,
  } = options;

  // Guarded: no EventSource available (SSR / disabled / test override) — the
  // caller keeps whatever it fetched statically and we stream nothing.
  if (EventSourceImpl === undefined) {
    return { close() {} };
  }

  onStatus?.("connecting");
  const es = new EventSourceImpl(url);

  const handleSnapshot = (event: MessageEvent): void => {
    try {
      const snapshot = JSON.parse(event.data) as DomainSnapshot;
      onSnapshot(snapshot);
    } catch {
      // A partial/garbled frame must never crash the UI — skip it; the next
      // change pushes a fresh, complete snapshot.
    }
  };

  es.addEventListener("snapshot", handleSnapshot as EventListener);
  es.onopen = () => onStatus?.("connected");
  // EventSource auto-reconnects; onerror fires on drop while it retries.
  es.onerror = () => onStatus?.("reconnecting");

  return {
    close() {
      es.removeEventListener("snapshot", handleSnapshot as EventListener);
      es.close();
    },
  };
}
