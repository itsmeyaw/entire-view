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
- **Real-time** — a Server-Sent Events stream pushes a fresh snapshot on every
  detected change (session file write, checkpoint ref move, HEAD move).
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

## Getting Started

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
bun run build      # tsc -b && vite build → dist/
```

The server serves `dist/` when present, falling back to the repo-root
`index.html` template before a build.

---

## Usage

| Command             | What it does                                                    |
| ------------------- | --------------------------------------------------------------- |
| `bun run start`     | Start the localhost server against the current git repo         |
| `bun run dev`       | Vite dev server with HMR (frontend only)                        |
| `bun run build`     | Type-check and build the production frontend into `dist/`       |
| `bun run preview`   | Preview the production build                                     |
| `bun test`          | Run the full test suite (Bun test runner)                       |
| `bun run lint`      | Lint with Oxlint                                                 |

The executable is also declared as a `bin` (`entire-view`), so once linked it
can be invoked directly inside any repository.

---

## How It Works

entire-view is organized around three **seams**, each independently testable:

```
 ┌────────────────────────┐   ┌────────────────────────┐   ┌────────────────────────┐
 │ Seam 1 — Reader        │   │ Seam 2 — HTTP + SSE API │   │ Seam 3 — React shell   │
 │ repo dir → snapshot    │──▶│ /api/* + /api/events    │──▶│ master–detail dashboard│
 │ (server/reader)        │   │ (server/server.ts)      │   │ (src/)                 │
 └────────────────────────┘   └────────────────────────┘   └────────────────────────┘
```

### Seam 1 — Reader (`server/reader/`)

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

### Seam 2 — HTTP + SSE API (`server/server.ts`)

A Bun server bound to `127.0.0.1`. Routes:

| Method | Route                          | Purpose                                              |
| ------ | ------------------------------ | ---------------------------------------------------- |
| `GET`  | `/api/snapshot`                | Full `DomainSnapshot` as JSON                        |
| `GET`  | `/api/events`                  | SSE stream: `snapshot` events + keep-alive `ping`s   |
| `GET`  | `/api/branch/:branch`          | Branch detail (timeline, commits-ahead, stats, trail)|
| `GET`  | `/api/session/:cp/:index`      | Session transcript for a committed checkpoint        |
| `GET`  | `/api/commit/:checkpointId`    | Landing commit + trailers + scoped diffs             |
| `POST` | `/api/open-file`               | Open a validated repo file in `$EDITOR` (read-only)  |
| `GET`  | *anything else*                | Static assets, with SPA fallback to `index.html`     |

The SSE stream (`/api/events`) shares **one** change stream
(`server/watch.ts` — fs.watch + polling, debounced) across all connected
clients, and sends the whole snapshot on each change. `/api/open-file` validates
the path is an existing file inside the repo (no traversal) and only *stats +
launches an editor* — it never writes refs, sessions, or checkpoints.

### Seam 3 — React shell (`src/`)

React 19 + Vite 8 + Tailwind v4, with **shadcn UI components** throughout. A
master–detail layout:

- **`Dashboard.tsx`** — the lane list (master). Each `LaneCard` shows status, a
  live dot + progress, attribution, and expands to reveal its sessions.
  Subscribes to `/api/events` for real-time updates.
- **`BranchDetail.tsx`** — branch stats, commit timeline, commits-ahead, and the
  trail section.
- **`SessionDetail.tsx`** — chat-style transcript, collapsible tool-call rows,
  full token breakdown, the landing commit section, and the safe convenience
  actions.
- **`DiffView.tsx`** — rendered file diffs.
- **`selection.ts`** — the `Selection` union that drives the detail pane.

The client API and utilities live in `lib/` (`api.ts`, `events.ts`,
`clipboard.ts`, `resume-command.ts`).

### Shared contract (`shared/snapshot.ts`)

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
├── src/                 # Seam 3 — React shell (Dashboard, BranchDetail, SessionDetail, DiffView)
│   └── index.ts         # `entire-view` executable entry point
├── server/
│   ├── cli.ts           # testable CLI core (run(): verify git repo → start server)
│   ├── server.ts        # Seam 2 — HTTP + SSE API and static host
│   ├── watch.ts         # shared change stream (fs.watch + poll, debounced)
│   ├── open-file.ts     # #9 — validated, read-only editor launch
│   └── reader/          # Seam 1 — versioned fail-soft reader (→ DomainSnapshot)
├── shared/
│   └── snapshot.ts      # shared domain-snapshot contract (single source of truth)
├── lib/                 # frontend client (api, events, clipboard, resume-command)
├── components/          # shadcn UI components
└── CONTEXT.md           # domain glossary
```

The path alias `@/*` maps to the repository root, so `shared/` and `server/`
are importable from both the server and the frontend.

---

## Development

- **Runtime & tooling:** Bun (never npm/pnpm/vite directly for scripts).
- **Testing:** test-driven development with the Bun test runner. DOM tests use
  happy-dom, registered via `test-setup.ts`. The suite currently runs
  **202 tests** green.
- **Frontend:** shadcn components (not raw Tailwind).
- **Reader contract:** keep `shared/snapshot.ts` additive; bump
  `SNAPSHOT_SCHEMA_VERSION` only on breaking changes.

### Design constraints (invariants)

- **Read-only** — never write git refs, `.git/entire-sessions/`, or checkpoints.
- **No `entire` binary dependency** — read the data directly from git.
- **Localhost only** — the server binds `127.0.0.1`.
- **Fail soft** — surface unparseable data as warnings, never crash.
