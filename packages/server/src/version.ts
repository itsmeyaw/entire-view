/**
 * Resolves the released version of `entire-view`.
 *
 * The version is injected at build time via a Bun `--define` that replaces the
 * `__ENTIRE_VIEW_VERSION__` global with a string literal:
 *
 *   bun build --define '__ENTIRE_VIEW_VERSION__="1.2.3"'
 *
 * In dev and tests the define is absent, so we fall back to a clear sentinel.
 */

declare const __ENTIRE_VIEW_VERSION__: string | undefined;

/** Fallback version used when no build-time version was injected. */
export const DEV_VERSION = "0.0.0-dev";

/** Returns the injected build-time version, or the dev fallback. */
export function getVersion(): string {
  return typeof __ENTIRE_VIEW_VERSION__ !== "undefined"
    ? __ENTIRE_VIEW_VERSION__
    : DEV_VERSION;
}
