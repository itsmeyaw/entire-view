/**
 * Master–detail selection contract (Seam 3) — #4, extended by #5.
 *
 * The single source of truth for "what is selected in the detail pane". Lifted
 * into `Dashboard` and threaded down to the master lane list via `onSelect`.
 * Kept in its own module (type-only imports, no React/DOM) so both #4 (branch
 * selection) and #5 (session selection) can import it without a circular
 * dependency on the Dashboard component.
 *
 * The `"session"` variant carries the branch + a display `sessionId` plus, when
 * the selection originates from a lane's session list (#5), the resolved
 * `(checkpointId, index)` and the `Session` summary so the detail pane can
 * render `<SessionDetail>` directly. A sessionId-only session selection (e.g. a
 * deep link) omits those and the detail pane shows a resolving placeholder.
 */
import type { Session } from "@/shared/snapshot";

export type Selection =
  | { kind: "branch"; branch: string }
  | {
      kind: "session";
      branch: string;
      sessionId: string;
      /** Full checkpoint id the session lives under (ULID or 12-hex). */
      checkpointId?: string;
      /** Numbered session shard index under the checkpoint. */
      index?: number;
      /** The session summary, when selected from a lane's expanded list. */
      session?: Session;
    };
