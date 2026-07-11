/**
 * Open-file-in-editor — SEAM 2 safe convenience (#9).
 *
 * Launching the user's editor requires a SERVER action (a browser can't spawn a
 * process). This module provides the two PURE, testable pieces used by the
 * `POST /api/open-file` handler:
 *
 *   - `resolveRepoFile`  — validate a requested path is a real file INSIDE the
 *                          repo (no traversal escape), returning its absolute
 *                          path.
 *   - `buildEditorCommand` — resolve the editor argv from `$VISUAL`/`$EDITOR`
 *                          (fallback `open -t` on darwin, else `code`).
 *
 * CRITICAL (read-only guarantee): this endpoint only READS the filesystem
 * (stat) and LAUNCHES an editor process. It NEVER writes to git refs,
 * `.git/entire-sessions/`, or checkpoints — launching an editor is not a
 * mutation of git/`entire` state (see issue #9). The path validation here is
 * what keeps the launch scoped to files already in the repo.
 */

import { isAbsolute, join, relative, resolve } from "node:path";
import { stat } from "node:fs/promises";

/** Result of {@link resolveRepoFile}: a validated absolute path, or an error. */
export type ResolveResult =
  | { ok: true; path: string }
  | { ok: false; error: string };

/**
 * Validate that `requested` (relative to `repoRoot`, or an absolute path) names
 * an existing regular file INSIDE `repoRoot`. Rejects empty paths, paths that
 * escape the repo via traversal, and non-existent files. Returns the resolved
 * absolute path on success.
 */
export async function resolveRepoFile(
  repoRoot: string,
  requested: string,
): Promise<ResolveResult> {
  if (!requested || requested.trim().length === 0) {
    return { ok: false, error: "empty path" };
  }

  const root = resolve(repoRoot);
  const abs = isAbsolute(requested)
    ? resolve(requested)
    : resolve(join(root, requested));

  // Containment check: the resolved path must be within the repo root. A path
  // that escapes yields a relative path starting with ".." or an absolute one.
  const rel = relative(root, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    return { ok: false, error: "path is outside the repository" };
  }

  try {
    const st = await stat(abs);
    if (!st.isFile()) {
      return { ok: false, error: "path is not a file" };
    }
  } catch {
    return { ok: false, error: "file does not exist" };
  }

  return { ok: true, path: abs };
}

/**
 * Build the editor launch argv for `filePath`. Uses `$VISUAL` then `$EDITOR`
 * (each may carry flags, e.g. `code -g`), falling back to `open -t` on macOS
 * and `code` elsewhere. Pure — it only computes the argv; spawning is done by
 * the caller (and is injectable in tests).
 */
export function buildEditorCommand(
  env: Record<string, string | undefined>,
  filePath: string,
  platform: NodeJS.Platform | string = process.platform,
): string[] {
  const configured = env.VISUAL ?? env.EDITOR;
  if (configured && configured.trim().length > 0) {
    const parts = configured.trim().split(/\s+/);
    return [...parts, filePath];
  }
  if (platform === "darwin") {
    return ["open", "-t", filePath];
  }
  return ["code", filePath];
}
