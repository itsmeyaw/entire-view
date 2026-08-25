/**
 * Live snapshot stream (#7 live, SEAM 2 consumer) — tRPC subscription client.
 *
 * Wraps the tRPC `onSnapshot` subscription (served over SSE by
 * `httpSubscriptionLink`, see ADR 0003) behind the SAME interface the Dashboard
 * has always injected, so swapping the raw `EventSource` for tRPC touched no
 * component. Each yielded {@link DomainSnapshot} is forwarded to `onSnapshot`;
 * the server yields a fresh snapshot on connect and after every detected change
 * (live-session write, checkpoints-ref move, HEAD move), so the client simply
 * replaces its snapshot state each time.
 *
 * RECONNECT: tRPC's subscription link auto-reconnects on drop; we surface the
 * transitions via `onStatus` ("connecting"/"connected"/"reconnecting") from the
 * subscription lifecycle callbacks so the UI can show a connection indicator.
 *
 * TESTABILITY: the Dashboard injects a fake `subscribeToSnapshots` in tests, so
 * this default implementation never runs there. A `client` is injectable purely
 * so a test COULD drive the real adapter against a fake tRPC client; it defaults
 * to the shared `trpc` client.
 */

import type { DomainSnapshot, ProjectChange } from "@entire-view/lib";
import { trpc, type TrpcClient } from "./trpc";

/** Connection status surfaced to the UI. */
export type SnapshotStreamStatus = "connecting" | "connected" | "reconnecting";

/** Options for {@link subscribeToSnapshots}. */
export interface SubscribeToSnapshotsOptions {
  /** Called with each fresh snapshot yielded by the server. */
  onSnapshot: (snapshot: DomainSnapshot) => void;
  /** Called on connection-state transitions (for a connection indicator). */
  onStatus?: (status: SnapshotStreamStatus) => void;
  /** tRPC client to subscribe through. Defaults to the shared `trpc` client. */
  client?: TrpcClient;
}

/** A live subscription handle. */
export interface SnapshotStreamHandle {
  /** Close the stream and detach listeners. Idempotent. */
  close(): void;
}

export interface ProjectChangeStreamOptions {
  onChange: (change: ProjectChange) => void;
  onStatus?: (status: SnapshotStreamStatus | "unavailable") => void;
  client?: TrpcClient;
}

/** Subscribe once for all project read models; scoped revisions prevent per-page streams. */
export function subscribeToProjectChanges(options: ProjectChangeStreamOptions): SnapshotStreamHandle {
  const { onChange, onStatus, client = trpc } = options;
  onStatus?.("connecting");
  // Happy DOM tests can load a stale workspace type proxy before the server
  // router is rebuilt. Treat that transport absence as unavailable, not a UI
  // crash; production's typed proxy always exposes this procedure.
  if (!client.onProjectChange) {
    return { close() {} };
  }
  const subscription = client.onProjectChange.subscribe(undefined, {
    onData: onChange,
    onStarted: () => onStatus?.("connected"),
    onError: () => onStatus?.("reconnecting"),
    onConnectionStateChange: (state: { state: string }) => {
      if (state.state === "connecting") onStatus?.("reconnecting");
      else if (state.state === "pending") onStatus?.("connected");
    },
  });
  return { close: () => subscription.unsubscribe() };
}

/**
 * Open a subscription to the snapshot stream. Returns a handle whose `close()`
 * tears the connection down.
 */
export function subscribeToSnapshots(
  options: SubscribeToSnapshotsOptions,
): SnapshotStreamHandle {
  const { onSnapshot, onStatus, client = trpc } = options;

  onStatus?.("connecting");

  const subscription = client.onSnapshot.subscribe(undefined, {
    onData: (snapshot: DomainSnapshot) => {
      onSnapshot(snapshot);
    },
    onStarted: () => onStatus?.("connected"),
    // The subscription link auto-reconnects; an error mid-stream means it is
    // retrying, which the UI shows as "reconnecting".
    onError: () => onStatus?.("reconnecting"),
    onConnectionStateChange: (state: { state: string }) => {
      if (state.state === "connecting") onStatus?.("reconnecting");
      else if (state.state === "pending") onStatus?.("connected");
    },
  });

  return {
    close() {
      subscription.unsubscribe();
    },
  };
}
