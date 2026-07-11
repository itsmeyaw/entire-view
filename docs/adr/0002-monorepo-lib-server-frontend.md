# 2. Restructure into a Bun-workspace monorepo (lib / server / frontend)

Date: 2026-07-11

## Status

Accepted

## Context

entire-view began as a single package with three coexisting concerns in one
tree: `src/` (React frontend), `server/` (Bun HTTP server + `reader/`), and a
grab-bag `lib/` (frontend fetch/SSE clients) plus `shared/snapshot.ts` (the
domain contract imported by both sides). One `@/*` alias mapped to the repo
root, one `package.json` mixed React and Bun-server dependencies, and the
`entire-view` bin (`src/index.ts`) lived in the frontend tree while actually
booting the server. The boundaries existed only as directory names, not as
enforced package edges.

## Decision

Split into three Bun workspaces under `packages/*`:

- **`@entire-view/lib`** — the shared domain contract (`snapshot.ts` and its
  `emptySnapshot`/`emptyTokenUsage` factories). Zero dependencies, no
  runtime/platform imports; both other packages depend on it.
- **`@entire-view/server`** — the Bun server, `reader/`, CLI, and the
  `entire-view` bin (which moved here, since it boots the server).
- **`@entire-view/frontend`** — the React app, shadcn components, and the
  browser-only client helpers (`clipboard`, `utils`).

Bun native workspaces (`workspaces: ["packages/*"]`) orchestrate the build; no
Turborepo/nx. Each package owns its `@/*` alias (mapped to its own root, so
shadcn's `components.json` keeps working); cross-package imports go through
package names (`@entire-view/lib`).

## Consequences

- **Positive:** Package boundaries are now enforced by the dependency graph, not
  convention. Frontend and server dependency sets are separated. The bin lives
  with the code it launches.
- **Negative:** The server must resolve the frontend's built `dist/` across
  packages at runtime (prod), while dev keeps the Vite proxy. More
  `package.json`/tsconfig wiring than a single package.
- **Note:** The `entire-cli` Go submodule is unrelated to the JS build and stays
  at the repo root, outside `packages/*`.
