/**
 * Change detection for real-time updates (#7 live).
 *
 * `createChangeStream` watches a repo for anything that should refresh the
 * dashboard and emits debounced {@link ChangeEvent}s to subscribers. The SSE
 * route (`GET /api/events` in `server.ts`) turns each event into a fresh
 * snapshot pushed to the browser.
 *
 * WHAT IT WATCHES (all READ-ONLY — never writes git/entire state):
 *   1. `fs.watch` on `<git-common-dir>/entire-sessions/` — instant signal when
 *      a live session file is created/updated/removed (agent turns, files
 *      touched, phase changes).
 *   2. A short-interval (~1s) POLL of two fingerprints that `fs.watch` can't
 *      observe reliably: the `entire/checkpoints/v1` ref (a new checkpoint
 *      landing after a commit) and `HEAD` (branch switches / new commits).
 *      Git ref updates are not reliably delivered by `fs.watch` (packed refs,
 *      atomic renames), so polling is the robust path.
 *
 * DEBOUNCE: a session file is written in several syscalls; `fs.watch` fires
 * multiple times per logical change and a poll may coincide. We coalesce all
 * signals within `debounceMs` into a SINGLE event carrying the set of reasons,
 * so a mid-write burst never floods clients (and partial writes are tolerated
 * by the reader when the snapshot is rebuilt).
 *
 * TESTABILITY: `pollMs`/`debounceMs` are injectable so tests run fast, and the
 * stream is a plain subscribe/close object with no server coupling.
 */

import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "./reader/discovery";
import { resolveSessionsDir } from "./reader/live-sessions";

/** Why a change was detected. A single event may carry several reasons. */
export type ChangeReason =
  | "sessions" // an entire-sessions/*.json (or sibling) changed
  | "checkpoints-ref" // the entire/checkpoints/v1 ref moved
  | "head"; // HEAD moved (commit / branch switch)

/** A debounced change signal handed to subscribers. */
export interface ChangeEvent {
  /** The distinct reasons coalesced into this event. */
  reasons: ChangeReason[];
  /** Epoch ms when the event was emitted. */
  at: number;
  /** Monotonic within this stream, allowing clients to discard old events. */
  revision: number;
  /** Read models affected by this event; the shell keeps one subscription. */
  scopes: ("project" | "sessions" | "snapshot")[];
}

/** Options for {@link createChangeStream}. */
export interface CreateChangeStreamOptions {
  /** A directory inside the git repo to watch. */
  repoDir: string;
  /** Ref/HEAD poll interval in ms. Defaults to 1000 (~1s per the AC). */
  pollMs?: number;
  /** Debounce window in ms for coalescing signals. Defaults to 150. */
  debounceMs?: number;
}

/** A running change stream. */
export interface ChangeStream {
  /** Register a listener; returns an unsubscribe function. */
  subscribe(listener: (event: ChangeEvent) => void): () => void;
  /** Stop all watchers/polling and release resources. Idempotent. */
  close(): void;
}

/** Read the SHA a ref points at, or `undefined` when the ref is absent. */
async function refSha(repoDir: string, ref: string): Promise<string | undefined> {
  const res = await runGit(repoDir, ["rev-parse", "--verify", "--quiet", ref]);
  if (!res.ok) return undefined;
  const sha = res.stdout.trim();
  return sha.length > 0 ? sha : undefined;
}

/**
 * A cheap fingerprint of the entire-sessions dir: `name:mtimeMs:size` for each
 * entry, sorted + joined. Changes whenever a session file is created, removed,
 * or rewritten. Used as a poll-based fallback so we never miss a live-session
 * change even when `fs.watch` couldn't arm (dir created after startup) or the
 * platform drops events. Absent dir => empty fingerprint.
 */
async function sessionsFingerprint(dir: string | undefined): Promise<string> {
  if (dir === undefined) return "";
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return "";
  }
  const parts: string[] = [];
  for (const name of names.sort()) {
    try {
      const st = await stat(join(dir, name));
      parts.push(`${name}:${st.mtimeMs}:${st.size}`);
    } catch {
      // vanished between readdir and stat — ignore.
    }
  }
  return parts.join("\n");
}

/** Synchronous variant of {@link sessionsFingerprint} for baseline sampling. */
function sessionsFingerprintSync(dir: string | undefined): string {
  if (dir === undefined) return "";
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return "";
  }
  const parts: string[] = [];
  for (const name of names.sort()) {
    try {
      const st = statSync(join(dir, name));
      parts.push(`${name}:${st.mtimeMs}:${st.size}`);
    } catch {
      // vanished — ignore.
    }
  }
  return parts.join("\n");
}

/** Synchronously read a ref's SHA for baseline sampling, or `null` if absent. */
function refShaSync(repoDir: string, ref: string): string | null {
  try {
    const res = Bun.spawnSync(
      ["git", "rev-parse", "--verify", "--quiet", ref],
      { cwd: repoDir, stdout: "pipe", stderr: "pipe" },
    );
    if (res.exitCode !== 0) return null;
    const sha = res.stdout.toString().trim();
    return sha.length > 0 ? sha : null;
  } catch {
    return null;
  }
}

/** Synchronously resolve the entire-sessions dir for baseline sampling. */
function resolveSessionsDirSync(repoDir: string): string | undefined {
  try {
    const res = Bun.spawnSync(["git", "rev-parse", "--git-common-dir"], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (res.exitCode !== 0) return undefined;
    const commonDir = res.stdout.toString().trim();
    if (commonDir.length === 0) return undefined;
    const abs = commonDir.startsWith("/") ? commonDir : join(repoDir, commonDir);
    return join(abs, "entire-sessions");
  } catch {
    return undefined;
  }
}

/**
 * Create a change stream for `repoDir`. Starts watching/polling immediately;
 * the first ref/HEAD fingerprints are captured on the first poll so the
 * baseline is not reported as a change.
 */
export function createChangeStream(
  options: CreateChangeStreamOptions,
): ChangeStream {
  const { repoDir, pollMs = 1000, debounceMs = 150 } = options;

  const listeners = new Set<(event: ChangeEvent) => void>();
  let closed = false;
  let revision = 0;

  // Coalesced reasons awaiting the next debounced flush.
  const pendingReasons = new Set<ChangeReason>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  // Baseline fingerprints, sampled SYNCHRONOUSLY at construction so a mutation
  // that lands immediately after `createChangeStream()` returns is detected on
  // the first poll (rather than being silently absorbed into a late-sampled
  // baseline). `null` = ref/dir absent.
  let sessionsDir: string | undefined = resolveSessionsDirSync(repoDir);
  let checkpointsSha: string | null = refShaSync(
    repoDir,
    "refs/heads/entire/checkpoints/v1",
  );
  let headSha: string | null = refShaSync(repoDir, "HEAD");
  let sessionsFp = sessionsFingerprintSync(sessionsDir);

  let sessionsWatcher: FSWatcher | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  function flush(): void {
    flushTimer = undefined;
    if (closed || pendingReasons.size === 0) return;
    const event: ChangeEvent = {
      reasons: [...pendingReasons],
      at: Date.now(),
      revision: ++revision,
      scopes: ["project", "sessions", "snapshot"],
    };
    pendingReasons.clear();
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A misbehaving listener must not break the stream or other listeners.
      }
    }
  }

  function signal(reason: ChangeReason): void {
    if (closed) return;
    pendingReasons.add(reason);
    if (flushTimer === undefined) {
      flushTimer = setTimeout(flush, debounceMs);
    }
  }

  // 1) fs.watch the entire-sessions dir for instant live-session signals.
  async function startSessionWatch(): Promise<void> {
    const dir = sessionsDir ?? (await resolveSessionsDir(repoDir));
    sessionsDir = dir;
    if (dir === undefined || closed) return;
    try {
      // `recursive: false` — the dir is flat. Any create/modify/rename of a
      // session file (or its siblings) is a "sessions" signal.
      sessionsWatcher = watch(dir, { persistent: false }, () => {
        signal("sessions");
      });
      sessionsWatcher.on("error", () => {
        // Dir may not exist yet or be transiently unwatchable; the poll below
        // still catches ref/HEAD changes, and a later snapshot re-reads it.
      });
    } catch {
      // Dir absent — no live sessions yet. Poll still runs; if the dir appears
      // later, the next poll's re-arm (below) picks it up.
    }
  }

  // 2) Poll the checkpoints ref + HEAD (fs.watch is unreliable for refs) plus a
  // sessions-dir fingerprint fallback (catches session changes even when the
  // fs.watch couldn't arm or the platform dropped the event).
  async function poll(): Promise<void> {
    if (closed) return;
    if (sessionsDir === undefined) sessionsDir = await resolveSessionsDir(repoDir);
    const [nextCheckpoints, nextHead, nextSessions] = await Promise.all([
      refSha(repoDir, "refs/heads/entire/checkpoints/v1"),
      refSha(repoDir, "HEAD"),
      sessionsFingerprint(sessionsDir),
    ]);
    const nc = nextCheckpoints ?? null;
    const nh = nextHead ?? null;

    if (nc !== checkpointsSha) {
      checkpointsSha = nc;
      signal("checkpoints-ref");
    }
    if (nh !== headSha) {
      headSha = nh;
      signal("head");
    }
    if (nextSessions !== sessionsFp) {
      sessionsFp = nextSessions;
      signal("sessions");
    }

    // Re-arm the session watcher if it never started (dir appeared late).
    if (sessionsWatcher === undefined) void startSessionWatch();
  }

  void startSessionWatch();
  pollTimer = setInterval(() => void poll(), pollMs);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      if (pollTimer !== undefined) clearInterval(pollTimer);
      sessionsWatcher?.close();
      listeners.clear();
      pendingReasons.clear();
    },
  };
}
