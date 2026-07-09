/**
 * Clipboard helper — SEAM 3 safe convenience (#9).
 *
 * A thin, mockable wrapper over the browser Clipboard API so the copy actions
 * (resume command, session id, checkpoint id) stay testable without a real
 * browser clipboard. Read-only with respect to git/`entire` state — it only
 * writes to the OS clipboard.
 *
 * Copies text VERBATIM: callers pass full ULIDs / 12-hex ids / UUIDs and this
 * never truncates or transforms them.
 */

/**
 * Copy `text` to the system clipboard via `navigator.clipboard.writeText`.
 * Rejects if the Clipboard API is unavailable (e.g. insecure context) so
 * callers can surface a failure. Never mutates git or `entire` state.
 */
export async function copyText(text: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") {
    throw new Error("Clipboard API unavailable");
  }
  await clipboard.writeText(text);
}
