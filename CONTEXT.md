# Context

Glossary of domain terms for **entire-view**, a local, real-time visualization
tool for the [`entire`](./entire-cli) framework. Run as `entire-view` inside a
repository; it starts a local web server that visualizes the repo's `entire`
and git data as it changes.

This file is a glossary only — no implementation details.

entire-view is **read-only** with respect to git and `entire` state: it never
mutates sessions, checkpoints, or history. It may offer non-mutating
conveniences (copy a resume command, copy IDs, open a file in the editor).

## Terms

### Fleet
The set of agent-driven work happening across a single repository at once —
typically multiple branches (often in separate git worktrees), each with one or
more agent sessions. entire-view exists to make a fleet observable in real time.

### Lane
The primary organizing unit of the dashboard: **one lane per branch**. A lane
shows that branch's current state — any live session(s), the latest checkpoint,
and how it relates to its base. Because each git worktree checks out a distinct
branch, branch lanes also map naturally onto worktrees. Drilling into a lane
reveals that branch's history.

The dashboard uses a **master–detail** layout: the lanes stay visible (and live)
on one side while a detail panel on the other shows the currently selected
branch or session — so the fleet remains observable while inspecting one item.

### Session
(from `entire`) A complete interaction with an AI agent — its prompts,
responses, tool calls, files touched, token usage, and timestamps. A session may
be **live** (in-flight, tracked in `.git/entire-sessions/`) or **committed**
(condensed onto the `entire/checkpoints/v1` branch). Multiple sessions can run
concurrently on one branch.

### Checkpoint
(from `entire`) A point-in-time snapshot within a session, created when a commit
condenses in-flight work onto the permanent `entire/checkpoints/v1` branch.
Linked to the user's commit by an `Entire-Checkpoint` trailer.

### Trail
(from `entire`) A per-branch, PR-like object carrying runner outputs such as a
summary, risk assessment, review findings, and security notes. Present only when
the branch has trail data.

### Attribution
(from `entire`) The share of a commit's changes written by the agent vs. the
human, recorded in the `Entire-Attribution` commit trailer
(e.g. `73% agent (146/200 lines)`).
