# 4. Embed the frontend into a single compiled binary for distribution

Date: 2026-07-12

## Status

Accepted

## Context

We want to publish `entire-view` as a downloadable release: a user runs an
install script (`install.sh` / `install.ps1`), gets a binary, and runs
`entire-view` inside any repo — with no Bun installed and no npm/pnpm step.

`bun build --compile` produces a single self-contained native executable (the
Bun runtime plus the app's JS baked in), and cross-compiles to all our targets
(`darwin-arm64/x64`, `linux-x64/arm64`, `windows-x64`) from one runner.

The obstacle is how the server serves the React app. Today `server.ts`
(`resolveWebRoot`) reads the frontend package's built `dist/` **from disk at
runtime**, resolving it relative to `import.meta.dir` as a sibling under
`packages/` — the runtime edge ADR 0002 flagged. A `--compile` binary is a
single file with no sibling `dist/`, so compiled as-is it would serve a blank
page.

Vite additionally emits **content-hashed** asset filenames that change every
build, so the embedded assets can't be referenced by hardcoded paths.

## Decision

Embed the built frontend **into** the compiled binary rather than shipping
`dist/` alongside it.

- A post-`vite build` codegen step scans `dist/` and generates a `.ts` manifest
  that imports every asset with `{ type: "file" }` (so `bun build --compile`
  bundles them) and maps request path → embedded file.
- `server.ts` serves from that manifest when it is present, and falls back to
  the existing disk-based `resolveWebRoot` in dev (Vite proxy / pre-build /
  tests). The disk path is unchanged.

## Consequences

- **Positive:** Distribution is a single file per platform; the install script
  is a one-liner with no Bun prerequisite and no external asset layout. The
  hashed-filename problem is handled generically, so it stays correct as the
  frontend's asset set evolves (fonts, code-split chunks, images).
- **Negative:** Adds a generated manifest and a build step in the release path,
  and inverts ADR 0002's runtime disk-resolution note for the compiled artifact
  (dev still resolves from disk). Each binary carries the full Bun runtime, so
  assets are compressed into `.tar.gz` / `.zip` release assets.
- **Rejected:** Shipping the binary with a separate `dist/` folder (defeats the
  single-file install). Disabling Vite hashing and hardcoding a few
  `{ type: "file" }` imports (simpler, but loses cache-busting and breaks
  whenever the asset set changes).
