/**
 * CLI entry logic for `entire-view`.
 *
 * `run()` is the testable core: it verifies the cwd is inside a git repo,
 * starts the server, and returns a structured result (exit code, resolved
 * server, error message) WITHOUT calling `process.exit` or printing — so tests
 * can assert on it. The thin executable wrapper (`src/index.ts`) prints the URL
 * and translates the result into a real process exit.
 */

import { resolveRepoRoot } from "@/reader";
import { createServer, type EntireViewServer } from "./server";
import { getVersion } from "./version";

export interface RunOptions {
  /** Directory to run in (defaults to `process.cwd()`). */
  cwd?: string;
  /** Port to bind (defaults to 4517; use 0 for an ephemeral port in tests). */
  port?: number;
  /**
   * Report the version instead of starting a server. When true, `run()`
   * returns the version and exits early without touching the repo/git.
   */
  versionRequested?: boolean;
}

export interface RunResult {
  /** Process exit code: 0 on success, non-zero on failure. */
  exitCode: number;
  /** The running server, present only on success. */
  server?: EntireViewServer;
  /** A human-readable error message, present only on failure. */
  error?: string;
  /** The released version, present only for a version request. */
  version?: string;
}

/** Default port for the dev/prod server (arbitrary, memorable, unprivileged). */
export const DEFAULT_PORT = 4517;

function configuredPort(): number {
  const value = Number.parseInt(process.env.ENTIRE_VIEW_PORT ?? "", 10);
  return Number.isInteger(value) && value >= 0 && value <= 65535
    ? value
    : DEFAULT_PORT;
}

/**
 * Verify the cwd is a git repo and start the server. Does not print or exit;
 * returns a structured result for the caller (and tests) to act on.
 */
export async function run(options: RunOptions = {}): Promise<RunResult> {
  if (options.versionRequested === true) {
    return { exitCode: 0, version: getVersion() };
  }

  const cwd = options.cwd ?? process.cwd();
  const port = options.port ?? configuredPort();

  const repoRoot = await resolveRepoRoot(cwd);
  if (repoRoot === undefined) {
    return {
      exitCode: 1,
      error:
        `entire-view must be run inside a git repository, but ${cwd} is not ` +
        `inside a git repository.`,
    };
  }

  const server = createServer({ repoDir: repoRoot, port });
  return { exitCode: 0, server };
}
