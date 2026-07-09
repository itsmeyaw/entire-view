import { afterEach, describe, expect, test } from "bun:test";
import { subscribeToSnapshots } from "./events";
import type { DomainSnapshot } from "@/shared/snapshot";
import { emptySnapshot } from "@/shared/snapshot";

/**
 * A minimal fake EventSource matching the DOM contract we depend on: named
 * `addEventListener`, `onerror`, `onopen`, `readyState`, and `close`. Lets us
 * drive `snapshot` events, error/reconnect transitions, and assert cleanup —
 * with no real network and no real browser EventSource.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  readyState = 0; // CONNECTING
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Set<(e: MessageEvent) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: (e: MessageEvent) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }

  removeEventListener(type: string, fn: (e: MessageEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2; // CLOSED
  }

  /** Test helper: emit a named event carrying `data`. */
  emit(type: string, data: string): void {
    this.readyState = 1; // OPEN
    const evt = { data } as MessageEvent;
    for (const fn of this.listeners.get(type) ?? []) fn(evt);
  }
}

afterEach(() => {
  FakeEventSource.instances = [];
});

describe("subscribeToSnapshots", () => {
  test("parses snapshot events and forwards them to onSnapshot", () => {
    const snapshots: DomainSnapshot[] = [];
    const handle = subscribeToSnapshots({
      url: "/api/events",
      onSnapshot: (s) => snapshots.push(s),
      EventSourceImpl: FakeEventSource as unknown as typeof EventSource,
    });

    const es = FakeEventSource.instances[0];
    expect(es.url).toBe("/api/events");

    const snap = emptySnapshot("/repo");
    es.emit("snapshot", JSON.stringify(snap));

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].repoRoot).toBe("/repo");

    handle.close();
    expect(es.closed).toBe(true);
  });

  test("ignores malformed snapshot payloads (does not throw)", () => {
    const snapshots: DomainSnapshot[] = [];
    const handle = subscribeToSnapshots({
      url: "/api/events",
      onSnapshot: (s) => snapshots.push(s),
      EventSourceImpl: FakeEventSource as unknown as typeof EventSource,
    });
    const es = FakeEventSource.instances[0];

    expect(() => es.emit("snapshot", "{not json")).not.toThrow();
    expect(snapshots).toHaveLength(0);

    handle.close();
  });

  test("reports connection state changes via onStatus (open/error)", () => {
    const statuses: string[] = [];
    subscribeToSnapshots({
      url: "/api/events",
      onSnapshot: () => {},
      onStatus: (s) => statuses.push(s),
      EventSourceImpl: FakeEventSource as unknown as typeof EventSource,
    });
    const es = FakeEventSource.instances[0];

    es.onopen?.();
    es.onerror?.();

    expect(statuses).toContain("connected");
    expect(statuses).toContain("reconnecting");
  });

  test("returns a no-op guarded handle when no EventSource is available", () => {
    const handle = subscribeToSnapshots({
      url: "/api/events",
      onSnapshot: () => {},
      EventSourceImpl: undefined,
    });
    // No instance created; close() is safe to call.
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(() => handle.close()).not.toThrow();
  });
});
