#!/usr/bin/env bun
/**
 * `entire-view` executable entry point.
 *
 * Thin I/O wrapper around `run()` (server/cli.ts): starts the server against
 * the current working directory, prints the localhost URL to stdout, and exits
 * non-zero with a clear message when run outside a git repository.
 *
 * It does NOT auto-open a browser (keeps tests and headless use clean).
 */

import { run } from "@/server/cli";

const result = await run();

if (result.exitCode !== 0 || result.server === undefined) {
  console.error(`error: ${result.error ?? "failed to start entire-view"}`);
  process.exit(result.exitCode || 1);
}

console.log(`entire-view is running at ${result.server.url}`);
console.log("Press Ctrl+C to stop.");
