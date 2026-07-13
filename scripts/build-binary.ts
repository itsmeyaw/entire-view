#!/usr/bin/env bun
/**
 * Cross-compile a self-contained single-file `entire-view` binary (#16).
 *
 * Pipeline (per the ADR 0004 build story):
 *   1. `vite build` the frontend            (packages/frontend -> dist/)
 *   2. embed codegen                         (writes the gitignored manifest)
 *   3. `bun build --compile --target=<t>`    of packages/server/src/bin.ts,
 *      injecting the version via `--define '__ENTIRE_VIEW_VERSION__="..."'`
 *   4. emit dist-bin/<platform>/entire-view[.exe]
 *
 * Step 1+2 (frontend build + embed codegen) are target-INDEPENDENT and run
 * exactly ONCE per invocation, before any compile. Pass `--skip-frontend` when
 * a caller (e.g. the release workflow) already produced `dist/` and the
 * manifest and only wants to compile.
 *
 * ─── FROZEN CONTRACT (release workflow #17 and installers #18/#19 depend on
 *     these — do not change without coordinating those issues) ───────────────
 *
 * The five supported platforms, and their Bun `--target` triples:
 *
 *   platform (asset name)   bun --target            output binary
 *   ─────────────────────   ─────────────────────   ───────────────────────────
 *   darwin-arm64            bun-darwin-arm64        dist-bin/darwin-arm64/entire-view
 *   darwin-x64              bun-darwin-x64          dist-bin/darwin-x64/entire-view
 *   linux-x64               bun-linux-x64           dist-bin/linux-x64/entire-view
 *   linux-arm64             bun-linux-arm64         dist-bin/linux-arm64/entire-view
 *   windows-x64             bun-windows-x64         dist-bin/windows-x64/entire-view.exe
 *
 * Binary name: `entire-view` on every platform except windows-x64, which gets
 * `entire-view.exe` (Bun appends `.exe` for the windows target).
 *
 * Output layout: `dist-bin/<platform>/entire-view[.exe]` at the repo root.
 * `dist-bin/` is gitignored; binaries are never committed.
 *
 * ─── Invocation ─────────────────────────────────────────────────────────────
 *
 *   bun run scripts/build-binary.ts [--target <platform|all>] \
 *                                   [--version <v>] [--skip-frontend]
 *
 * or via the root package.json script:
 *
 *   bun run build:binary -- [--target <platform|all>] [--version <v>] \
 *                           [--skip-frontend]
 *
 * Flags (a positional platform name is also accepted, e.g. `... darwin-arm64`):
 *   --target, -t <platform|all>   Platform to build (see table). `all` or an
 *                                 omitted target builds all five. Repeatable.
 *   --version, -v <v>             Version to inject. Falls back to the
 *                                 ENTIRE_VIEW_VERSION env var, then `0.0.0-dev`.
 *   --skip-frontend               Skip `vite build` + embed codegen (a caller
 *                                 already produced dist/ and the manifest).
 *   --help, -h                    Print usage and exit.
 *
 * Examples:
 *   bun run scripts/build-binary.ts                       # all 5, dev version
 *   bun run scripts/build-binary.ts --target darwin-arm64
 *   bun run scripts/build-binary.ts -t linux-x64 -v 1.2.3
 *   ENTIRE_VIEW_VERSION=1.2.3 bun run scripts/build-binary.ts --target all
 *   # build frontend once, then compile many without rebuilding it:
 *   bun run scripts/build-binary.ts -t linux-x64
 *   bun run scripts/build-binary.ts -t windows-x64 --skip-frontend
 */

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** Repo root: this file is at scripts/build-binary.ts. */
const REPO_ROOT = resolve(import.meta.dir, "..");
const DIST_BIN = join(REPO_ROOT, "dist-bin");
const BIN_ENTRY = join(REPO_ROOT, "packages", "server", "src", "bin.ts");
const FRONTEND_DIR = join(REPO_ROOT, "packages", "frontend");
const EMBED_CODEGEN = join(FRONTEND_DIR, "scripts", "embed-codegen.ts");

/** Default version when neither --version nor ENTIRE_VIEW_VERSION is set. */
const DEV_VERSION = "0.0.0-dev";

/**
 * FROZEN platform → Bun target mapping. The keys are the canonical platform
 * asset names used in output paths and (later) release asset names; the values
 * are the Bun `--target` triples.
 */
const PLATFORM_TARGETS = {
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64",
  "linux-x64": "bun-linux-x64",
  "linux-arm64": "bun-linux-arm64",
  "windows-x64": "bun-windows-x64",
} as const;

type Platform = keyof typeof PLATFORM_TARGETS;

const ALL_PLATFORMS = Object.keys(PLATFORM_TARGETS) as Platform[];

/** The binary's filename for a platform (`.exe` only on windows). */
function binaryName(platform: Platform): string {
  return platform === "windows-x64" ? "entire-view.exe" : "entire-view";
}

/** Absolute output path for a platform's compiled binary. */
function outfile(platform: Platform): string {
  return join(DIST_BIN, platform, binaryName(platform));
}

interface ParsedArgs {
  targets: Platform[];
  version: string;
  skipFrontend: boolean;
}

function printUsageAndExit(exitCode: number): never {
  console.log(
    [
      "Usage: bun run scripts/build-binary.ts [--target <platform|all>] " +
        "[--version <v>] [--skip-frontend]",
      "",
      "Platforms: " + ALL_PLATFORMS.join(", ") + ", all",
      "Version:   --version <v> | ENTIRE_VIEW_VERSION env | " + DEV_VERSION,
      "Flags:     --skip-frontend  skip vite build + embed codegen",
    ].join("\n"),
  );
  process.exit(exitCode);
}

function parseArgs(argv: string[]): ParsedArgs {
  const requested: Platform[] = [];
  let all = false;
  let version: string | undefined;
  let skipFrontend = false;

  const addTarget = (value: string): void => {
    if (value === "all") {
      all = true;
      return;
    }
    if (!(value in PLATFORM_TARGETS)) {
      console.error(
        `build-binary: unknown target "${value}". ` +
          `Valid: ${ALL_PLATFORMS.join(", ")}, all.`,
      );
      process.exit(1);
    }
    requested.push(value as Platform);
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") printUsageAndExit(0);
    else if (arg === "--skip-frontend") skipFrontend = true;
    else if (arg === "--target" || arg === "-t") addTarget(argv[++i] ?? "");
    else if (arg.startsWith("--target=")) addTarget(arg.slice("--target=".length));
    else if (arg === "--version" || arg === "-v") version = argv[++i] ?? "";
    else if (arg.startsWith("--version=")) version = arg.slice("--version=".length);
    else if (arg.startsWith("-")) {
      console.error(`build-binary: unknown flag "${arg}".`);
      printUsageAndExit(1);
    } else {
      // Positional platform name.
      addTarget(arg);
    }
  }

  const targets = all || requested.length === 0 ? ALL_PLATFORMS : [...new Set(requested)];
  const resolvedVersion =
    version ?? process.env.ENTIRE_VIEW_VERSION ?? DEV_VERSION;

  return { targets, version: resolvedVersion, skipFrontend };
}

/** Run a command, streaming its output; throw on non-zero exit. */
async function run(cmd: string[], label: string): Promise<void> {
  console.log(`\n$ ${cmd.join(" ")}`);
  const proc = Bun.spawn(cmd, {
    cwd: REPO_ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`${label} failed (exit ${code})`);
  }
}

/** Step 1+2: build the frontend once, then run the embed codegen once. */
async function buildFrontendAndEmbed(): Promise<void> {
  console.log("=== Building frontend (vite build) ===");
  await run(["bun", "run", "--cwd", "packages/frontend", "build"], "vite build");

  console.log("\n=== Embed codegen ===");
  await run(["bun", "run", EMBED_CODEGEN], "embed-codegen");
}

/** Step 3+4: compile bin.ts for one platform into dist-bin/<platform>/. */
async function compileTarget(platform: Platform, version: string): Promise<void> {
  const target = PLATFORM_TARGETS[platform];
  const out = outfile(platform);
  await mkdir(dirname(out), { recursive: true });

  console.log(`\n=== Compiling ${platform} (${target}) ===`);
  await run(
    [
      "bun",
      "build",
      "--compile",
      `--target=${target}`,
      "--define",
      `__ENTIRE_VIEW_VERSION__="${version}"`,
      "--outfile",
      out,
      BIN_ENTRY,
    ],
    `compile ${platform}`,
  );

  if (!existsSync(out)) {
    throw new Error(`compile ${platform}: expected output missing at ${out}`);
  }
  console.log(`build-binary: wrote ${out}`);
}

async function main(): Promise<void> {
  const { targets, version, skipFrontend } = parseArgs(Bun.argv.slice(2));

  console.log(
    `build-binary: version=${version} targets=[${targets.join(", ")}] ` +
      `skipFrontend=${skipFrontend}`,
  );

  // Fresh output tree so stale binaries never linger.
  await rm(DIST_BIN, { recursive: true, force: true });

  if (skipFrontend) {
    if (!existsSync(join(FRONTEND_DIR, "dist", "index.html"))) {
      throw new Error(
        "build-binary: --skip-frontend was passed but " +
          "packages/frontend/dist/index.html is missing. Build the frontend " +
          "and run the embed codegen first, or drop --skip-frontend.",
      );
    }
    console.log("build-binary: --skip-frontend set; reusing existing dist/ + manifest.");
  } else {
    await buildFrontendAndEmbed();
  }

  for (const platform of targets) {
    await compileTarget(platform, version);
  }

  console.log(
    `\nbuild-binary: done. ${targets.length} binary(ies) under ${DIST_BIN}/`,
  );
  for (const platform of targets) {
    console.log(`  - ${platform}: ${outfile(platform)}`);
  }
}

main().catch((err: unknown) => {
  console.error(`\nbuild-binary: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
