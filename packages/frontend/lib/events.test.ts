import { describe, expect, mock, test } from "bun:test";
import { subscribeToSnapshots } from "./events";
import type { TrpcClient } from "./trpc";
import type { DomainSnapshot } from "@entire-view/lib";
import { emptySnapshot } from "@entire-view/lib";

/**
 * Subscription lifecycle callbacks that events.ts hands to
 * `client.onSnapshot.subscribe`. We capture them so tests can drive
 * `onData`/`onStarted`/`onError`/`onConnectionStateChange` directly.
 */
interface CapturedHandlers {
  onData?: (snapshot: DomainSnapshot) => void;
  onStarted?: () => void;
  onError?: (err: unknown) => void;
  onConnectionStateChange?: (state: { state: string }) => void;
}

/**
 * A minimal fake tRPC client whose `onSnapshot.subscribe(input, handlers)`
 * captures `handlers` and returns a subscription with a spied `unsubscribe`.
 * Lets us drive the subscription lifecycle and assert cleanup — no real client.
 */
function makeFakeClient() {
  let captured: CapturedHandlers | undefined;
  const unsubscribe = mock(() => {});
  const client = {
    onSnapshot: {
      subscribe: (_input: unknown, handlers: CapturedHandlers) => {
        captured = handlers;
        return { unsubscribe };
      },
    },
  };
  return {
    client: client as unknown as TrpcClient,
    get handlers() {
      return captured;
    },
    unsubscribe,
  };
}

describe("subscribeToSnapshots", () => {
  test("forwards snapshots to onSnapshot", () => {
    const snapshots: DomainSnapshot[] = [];
    const fake = makeFakeClient();

    const handle = subscribeToSnapshots({
      onSnapshot: (s) => snapshots.push(s),
      client: fake.client,
    });

    fake.handlers?.onData?.(emptySnapshot("/repo"));

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].repoRoot).toBe("/repo");

    handle.close();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("reports connection state via onStatus (connecting/connected/reconnecting)", () => {
    const statuses: string[] = [];
    const fake = makeFakeClient();

    subscribeToSnapshots({
      onSnapshot: () => {},
      onStatus: (s) => statuses.push(s),
      client: fake.client,
    });

    // events.ts calls onStatus("connecting") synchronously on subscribe.
    expect(statuses).toContain("connecting");

    fake.handlers?.onStarted?.();
    expect(statuses).toContain("connected");

    fake.handlers?.onError?.(new Error("drop"));
    expect(statuses).toContain("reconnecting");
  });

  test("maps onConnectionStateChange transitions to onStatus", () => {
    const statuses: string[] = [];
    const fake = makeFakeClient();

    subscribeToSnapshots({
      onSnapshot: () => {},
      onStatus: (s) => statuses.push(s),
      client: fake.client,
    });

    fake.handlers?.onConnectionStateChange?.({ state: "connecting" });
    expect(statuses).toContain("reconnecting");

    fake.handlers?.onConnectionStateChange?.({ state: "pending" });
    expect(statuses).toContain("connected");
  });

  test("forwards multiple snapshots in order", () => {
    const snapshots: DomainSnapshot[] = [];
    const fake = makeFakeClient();

    subscribeToSnapshots({
      onSnapshot: (s) => snapshots.push(s),
      client: fake.client,
    });

    fake.handlers?.onData?.(emptySnapshot("/one"));
    fake.handlers?.onData?.(emptySnapshot("/two"));
    fake.handlers?.onData?.(emptySnapshot("/three"));

    expect(snapshots.map((s) => s.repoRoot)).toEqual(["/one", "/two", "/three"]);
  });

  test("close() unsubscribes and is safe to call again", () => {
    const fake = makeFakeClient();

    const handle = subscribeToSnapshots({
      onSnapshot: () => {},
      client: fake.client,
    });

    handle.close();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);

    // Calling close() again must not throw.
    expect(() => handle.close()).not.toThrow();
  });
});
