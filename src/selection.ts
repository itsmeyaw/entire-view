/**
 * Master–detail selection contract (Seam 3) — #4.
 *
 * The single source of truth for "what is selected in the detail pane". Lifted
 * into `Dashboard` and threaded down to the master lane list via `onSelect`.
 * Kept in its own module (no React/DOM imports) so both #4 (branch selection)
 * and #5 (session selection) can import it without a circular dependency on
 * the Dashboard component.
 *
 * EXTENSION (keep additive): #5 adds the `"session"` variant it already needs;
 * the detail pane switches on `Selection["kind"]`.
 */
export type Selection =
  | { kind: "branch"; branch: string }
  | { kind: "session"; branch: string; sessionId: string };
