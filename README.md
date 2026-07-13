# entire-view

A local, real-time fleet dashboard for [`entire`](./entire-cli) — the AI-agent
session recorder. Run `entire-view` inside any git repository and it starts a
localhost web server that visualizes your `entire` and git data as it changes:
which branches have live agent sessions, their latest checkpoints, transcripts,
token usage, attribution, diffs, and per-branch trails.

entire-view is **read-only** with respect to git and `entire` state — it never
mutates sessions, checkpoints, or history. It reads `entire`'s data *directly*
from git and `.git` files, so it has **no dependency on the `entire` binary**.

---

## Highlights

- **Fleet at a glance** — one lane per branch, with live / idle / committed
  status, live progress, latest checkpoint, and base→HEAD relation.
- **Real-time** — a tRPC `onSnapshot` subscription (served over SSE) pushes a
  fresh snapshot on every detected change (session file write, checkpoint ref
  move, HEAD move).
- **Master–detail UI** — lanes stay visible and live on one side; a detail pane
  shows the selected branch or session on the other.
- **Deep session inspection** — chat-style transcript, collapsible tool calls,
  full token breakdown (including subagent tokens), and the landing commit's
  diff scoped to what the session touched.
- **Fail-soft reader** — a versioned adapter over `entire`'s on-disk format.
  Anything it can't parse is surfaced as a warning rather than crashing the
  dashboard.
- **Safe conveniences** — copy a resume command, copy full session/checkpoint
  IDs, or open a touched file in `$EDITOR`. None of these mutate git or
  `entire` state.
- **Localhost only** — the server binds `127.0.0.1`, so session data is never
  exposed on the network.

---

## Install

Install a released, self-contained binary with a single command — no Bun, no
build step. The installer detects your OS and architecture, downloads the
matching binary from the latest [GitHub Release](https://github.com/itsmeyaw/entire-view/releases),
and places it in `~/.entire-view/bin`. It prints a PATH hint rather than editing
your shell config.

**macOS / Linux** (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`):

```sh
curl -fsSL https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.sh | sh
```

**Windows** (`windows-x64`):

```powershell
irm https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.ps1 | iex
```

Once `~/.entire-view/bin` is on your `PATH`, run `entire-view` from inside any
git repository. Check the installed version with `entire-view --version`.

### Pin a specific version

By default the installer fetches the `latest` release. To install a specific
release instead, set the `ENTIRE_VIEW_VERSION` environment variable (a leading
`v` is optional):

```sh
# macOS / Linux
ENTIRE_VIEW_VERSION=1.2.3 curl -fsSL https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.sh | sh
```

```powershell
# Windows
$env:ENTIRE_VIEW_VERSION = "1.2.3"; irm https://raw.githubusercontent.com/itsmeyaw/entire-view/main/install.ps1 | iex
```

---

## Getting Started

The steps below build and run entire-view **from source** — for developing
entire-view itself. To just use the tool, see [Install](#install) above.

### Prerequisites

- [Bun](https://bun.sh) (used for the runtime, dev server, and test runner —
  not npm/pnpm)
- A git repository that contains `entire` data (or any git repo — the dashboard
  degrades gracefully when there's no `entire` data yet)

### Install

```bash
bun install
```

### Run

From inside the repository you want to observe:

```bash
bun run start
```

This starts the server on `http://127.0.0.1:4517` and prints the URL. Open it in
a browser. The process runs until you press `Ctrl+C`; it does **not** auto-open
a browser (keeps headless use clean).

If the current directory is not inside a git repository, the command exits
non-zero with a clear message.

### Build the frontend

```bash
bun run build      # typecheck (all packages) then frontend vite build → dist/
```

The server serves the frontend package's `dist/` when present, falling back to
the frontend package root's `index.html` template before a build.

---

## Usage

| Command                | What it does                                                       |
| ---------------------- | ----------------------------------------------------------------- |
| `bun run start`        | Start the localhost server against the current git repo           |
| `bun run dev:server`   | Bun server with `--watch` (serves `/trpc`)                        |
| `bun run dev:frontend` | Vite dev server with HMR (proxies `/trpc` → `127.0.0.1:4517`)     |
| `bun run build`        | `typecheck` then the frontend `vite build` into `dist/`           |
| `bun run typecheck`    | Type-check all three packages                                     |
| `bun test`             | Run the full test suite (Bun test runner)                         |
| `bun run lint`         | Lint with Oxlint                                                  |

There is no single `dev` script: run `dev:server` and `dev:frontend` in separate
terminals (Vite proxies `/trpc` to the Bun server). The `entire-view` executable
is declared as a `bin` on `@entire-view/server`, so once linked it can be invoked
directly inside any repository.

---

## How It Works

entire-view is organized around three **seams**, each independently testable:

```
 ┌──────────────────────────────┐   ┌──────────────────────────────┐   ┌──────────────────────────────┐
 │ Seam 1 — Reader              │   │ Seam 2 — tRPC API            │   │ Seam 3 — React shell         │
 │ repo dir → snapshot          │──▶│ /trpc (router + server)      │──▶│ master–detail dashboard      │
 │ (packages/server/src/reader) │   │ (packages/server/src)        │   │ (packages/frontend/src)      │
 └──────────────────────────────┘   └──────────────────────────────┘   └──────────────────────────────┘
```

### Seam 1 — Reader (`packages/server/src/reader/`)

A **versioned, fail-soft adapter** that turns a repository directory into a
`DomainSnapshot`. It reads three `entire` data sources directly:

1. **`entire/checkpoints/v1` git branch** — committed checkpoint metadata and
   transcripts, stored under a sharded `<id[:2]>/<id[2:]>/` tree. Tolerates both
   ULID (26-char) and 12-hex checkpoint IDs, chunked transcripts
   (`full.jsonl.001`), and the `compact_transcript_start` offset.
2. **`.git/entire-sessions/*.json`** — live, in-flight session state.
3. **Commit trailers** — `Entire-Checkpoint`, `Entire-Session`,
   `Entire-Strategy`, `Entire-Agent`, `Entire-Attribution`.

`readSnapshot(repoDir)` only throws for a non-git-repo (`NotAGitRepoError`);
every other problem is appended to `warnings`. Enrichment runs in order:
discover lanes → attach sessions → attach attribution → attach live sessions →
sort. Notable modules:

- `discovery.ts` — enumerate branches/worktrees into lanes
- `checkpoint.ts` — checkpoint ID handling, sharded paths, summaries
- `sessions.ts` / `transcript.ts` — session lists and transcript parsing/reassembly
- `git-context.ts` — landing commits, attribution, file diffs
- `trail.ts` — per-branch trail data
- `live-sessions.ts` — in-flight session detection
- `branch-detail.ts` — timeline, commits-ahead, aggregate stats

### Seam 2 — tRPC API (`packages/server/src/{router,server}.ts`)

A Bun server bound to `127.0.0.1`, with a single tRPC `AppRouter` mounted at
`/trpc` (via `fetchRequestHandler`). Everything else is static asset serving
with a SPA fallback to `index.html`. The router's procedures:

| Kind           | Procedure       | Input                        | Output                     |
| -------------- | --------------- | ---------------------------- | -------------------------- |
| `query`        | `snapshot`      | —                            | `DomainSnapshot`           |
| `query`        | `branch`        | `{ branch }`                 | `BranchDetail`             |
| `query`        | `session`       | `{ checkpointId, index }`    | `Transcript`               |
| `query`        | `landingCommit` | `{ checkpointId }`           | `LandingCommit \| null`    |
| `mutation`     | `openFile`      | `{ path }`                   | `{ path }`                 |
| `subscription` | `onSnapshot`    | —                            | `DomainSnapshot` (stream)  |

`onSnapshot` replaces the old SSE stream: it's an async generator that yields a
fresh snapshot on connect and again on every change, served over SSE by tRPC's
`httpSubscriptionLink`. It shares the same change stream
(`packages/server/src/watch.ts` — fs.watch + polling, debounced), created
per-subscription and torn down on disconnect, so a server with no live
subscribers pays no watcher cost.

Zod validates **inputs only** (the few small arguments). Output types are the
readers' return types and flow to the client purely by inference from
`AppRouter` (a type-only import) — nothing is re-validated at runtime, matching
the reader's fail-soft philosophy. `landingCommit` returns `null` (not an error)
when a checkpoint has no landing commit.

The API stays **read-only**: `openFile` is the only mutation-shaped procedure,
and it still never writes git or `entire` state — it validates the path is an
existing file inside the repo (no traversal) and only *stats + launches an
editor*, throwing when the path escapes the repo or is missing.

### Seam 3 — React shell (`packages/frontend/src/`)

React 19 + Vite 8 + Tailwind v4, with **shadcn UI components** throughout. A
master–detail layout:

- **`Dashboard.tsx`** — the lane list (master). Each `LaneCard` shows status, a
  live dot + progress, attribution, and expands to reveal its sessions.
  Subscribes to the tRPC `onSnapshot` subscription (through `lib/events.ts`) for
  real-time updates.
- **`BranchDetail.tsx`** — branch stats, commit timeline, commits-ahead, and the
  trail section.
- **`SessionDetail.tsx`** — chat-style transcript, collapsible tool-call rows,
  full token breakdown, the landing commit section, and the safe convenience
  actions.
- **`DiffView.tsx`** — rendered file diffs.
- **`selection.ts`** — the `Selection` union that drives the detail pane.

The browser client helpers live in `packages/frontend/lib/`: `trpc.ts` (the
vanilla `createTRPCClient<AppRouter>()`), `api.ts` and `events.ts` (thin,
injectable wrappers over that client that keep the same signatures the
components already used, so the REST→tRPC swap touched no component),
`clipboard.ts`, and `utils.ts`.

### Shared contract (`packages/lib/src/snapshot.ts` — `@entire-view/lib`)

The single source of truth for the data shape flowing through all three seams.
It has no platform-specific imports (no `bun:*`, `node:*`, or DOM) so both the
server and the frontend import it. The snapshot is fail-soft and versioned via
`SNAPSHOT_SCHEMA_VERSION`; the contract is kept additive across slices.

---

## Domain Model

| Term            | Meaning                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------ |
| **Fleet**       | All agent-driven work across a repo at once — multiple branches/worktrees, each with sessions.   |
| **Lane**        | The dashboard's organizing unit — one per branch. Maps naturally onto worktrees.                 |
| **Session**     | A complete interaction with an agent (prompts, tool calls, tokens). Live or committed.           |
| **Checkpoint**  | A point-in-time snapshot in a session, condensed onto `entire/checkpoints/v1`.                   |
| **Trail**       | A per-branch, PR-like object with summary, risk, review findings, and security notes.            |
| **Attribution** | The agent-vs-human share of a commit's lines (`Entire-Attribution` trailer).                     |

See [`CONTEXT.md`](./CONTEXT.md) for the full glossary.

---

## Project Layout

```
entire-view/
├── packages/
│   ├── lib/                    # @entire-view/lib — zero-dep shared contract
│   │   └── src/snapshot.ts     # the domain-snapshot contract (single source of truth)
│   ├── server/                 # @entire-view/server — Bun server + reader + bin
│   │   └── src/
│   │       ├── bin.ts          # `entire-view` executable entry point (boots the server)
│   │       ├── cli.ts          # testable CLI core (run(): verify git repo → start server)
│   │       ├── router.ts       # Seam 2 — the tRPC AppRouter (the API surface)
│   │       ├── server.ts       # Seam 2 — Bun server: mounts /trpc + static host
│   │       ├── watch.ts        # shared change stream (fs.watch + poll, debounced)
│   │       ├── open-file.ts    # #9 — validated, read-only editor launch
│   │       └── reader/         # Seam 1 — versioned fail-soft reader (→ DomainSnapshot)
│   └── frontend/               # @entire-view/frontend — React app
│       ├── src/                # Seam 3 — React shell (Dashboard, BranchDetail, …)
│       ├── lib/                # browser client (trpc, api, events, clipboard, utils)
│       └── components/         # shadcn UI components
├── entire-cli/                 # the `entire` Go submodule (unchanged, outside packages/)
└── CONTEXT.md                  # domain glossary
```

Bun native workspaces (`workspaces: ["packages/*"]`) orchestrate the build — no
Turborepo. Each package owns its own `@/*` alias mapped to its own root: in
`frontend`, `@/*` resolves to the frontend package root (so shadcn's
`@/components` and `@/lib/utils` keep working); in `server`, `@/*` resolves to
`packages/server/src`. Cross-package imports go through package names
(`@entire-view/lib`, and a type-only `import type { AppRouter } from
"@entire-view/server"` in the frontend).

---

## Development

- **Runtime & tooling:** Bun (never npm/pnpm/vite directly for scripts).
- **Testing:** test-driven development with the Bun test runner. DOM tests use
  happy-dom, registered via `test-setup.ts`. The suite currently runs
  **197 tests** green.
- **Frontend:** shadcn components (not raw Tailwind).
- **Reader contract:** keep `packages/lib/src/snapshot.ts` additive; bump
  `SNAPSHOT_SCHEMA_VERSION` only on breaking changes.
- **Architecture decisions:** the monorepo split and the tRPC-over-REST/SSE
  choice are recorded in [`docs/adr/0002-monorepo-lib-server-frontend.md`](./docs/adr/0002-monorepo-lib-server-frontend.md)
  and [`docs/adr/0003-trpc-over-rest-sse.md`](./docs/adr/0003-trpc-over-rest-sse.md).

### Design constraints (invariants)

- **Read-only** — never write git refs, `.git/entire-sessions/`, or checkpoints.
- **No `entire` binary dependency** — read the data directly from git.
- **Localhost only** — the server binds `127.0.0.1`.
- **Fail soft** — surface unparseable data as warnings, never crash.
