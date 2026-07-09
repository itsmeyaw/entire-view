/**
 * Shared domain-snapshot contract for entire-view.
 *
 * This module is the single source of truth for the shape of the data that
 * flows Reader (Seam 1) -> HTTP API (Seam 2) -> React shell (Seam 3). It is
 * imported by BOTH the Bun server and the frontend, so it must stay free of
 * any runtime/platform-specific imports (no `bun:*`, no `node:*`, no DOM).
 *
 * DESIGN: the snapshot is a fail-soft, versioned view over `entire`'s on-disk
 * format (see docs/adr/0001-read-entire-data-directly.md). It must always be
 * serializable to JSON and must degrade gracefully: anything the reader cannot
 * parse is surfaced via `warnings` rather than by throwing or by producing an
 * invalid shape.
 *
 * EXTENSION ROADMAP (keep this contract additive across slices):
 *   - #2 (this slice): empty-but-valid skeleton — `lanes: []`.
 *   - #3: populate `Lane` from committed `entire` data + worktree branches.
 *   - #4: branch-detail fields (timeline, commits-ahead, aggregate stats).
 *   - #5: `Session` list + transcript + token usage.
 *   - #6: diffs + git-as-context (landing commits, touched-file diffs).
 *   - #7: real-time SSE event contract (layered on top of this snapshot).
 *   - #8: `Trail` data in branch detail.
 *   - #9: safe conveniences (resume command, copyable IDs).
 *
 * When extending: prefer ADDING optional fields over changing existing ones,
 * and bump `SNAPSHOT_SCHEMA_VERSION` on any breaking change so the frontend
 * can detect a mismatch.
 */

/**
 * Monotonic schema version for the snapshot contract. Bump on breaking
 * changes. The frontend can compare this against the version it was built
 * against to detect an incompatible server.
 */
export const SNAPSHOT_SCHEMA_VERSION = 1 as const;

/**
 * The top-level payload returned by the Reader and by `GET /api/snapshot`.
 *
 * For this slice `lanes` is always empty; later slices populate it. The
 * top-level metadata (`schemaVersion`, `generatedAt`, `repoRoot`, `warnings`)
 * is stable and every later snapshot carries it.
 */
export interface DomainSnapshot {
  /** Contract version this payload conforms to. See SNAPSHOT_SCHEMA_VERSION. */
  schemaVersion: number;

  /** ISO 8601 timestamp of when this snapshot was produced. */
  generatedAt: string;

  /** Absolute path to the git repository root the snapshot was read from. */
  repoRoot: string;

  /**
   * One entry per active branch (a "Lane" in the domain glossary). Empty when
   * the repo has no `entire` data and no relevant worktree branches. #3 fills
   * this in.
   */
  lanes: Lane[];

  /**
   * Soft-degradation channel. Non-fatal problems encountered while reading
   * (unfamiliar/newer `entire` formats, partially-written files, unreadable
   * refs) are appended here instead of throwing, so a format drift never
   * breaks the whole dashboard. Empty when everything parsed cleanly.
   */
  warnings: string[];
}

/**
 * A branch lane — the primary organizing unit of the dashboard (one lane per
 * branch with agent activity or a worktree checkout).
 *
 * STUB: intentionally minimal for #2. #3 populates lanes and adds fields such
 * as branch name, worktree path, live/idle/committed status, latest
 * checkpoint, commits-ahead-of-base, and attribution. #4+ attach branch
 * detail, sessions, and trails. Kept as an open interface so later slices can
 * add fields without breaking this contract.
 */
export interface Lane {
  /** Branch name this lane represents (e.g. "main", "feature/foo"). */
  branch: string;
}

/**
 * Factory for the empty-but-valid snapshot. Used by the Reader when a repo has
 * no `entire` data, and as the canonical "empty state" shape for tests and the
 * frontend. Callers supply the resolved repo root; timestamp defaults to now.
 */
export function emptySnapshot(
  repoRoot: string,
  generatedAt: string = new Date().toISOString(),
): DomainSnapshot {
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt,
    repoRoot,
    lanes: [],
    warnings: [],
  };
}
