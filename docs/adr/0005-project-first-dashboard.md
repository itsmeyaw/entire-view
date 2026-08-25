# 5. Adopt a project-first dashboard modeled after entire.io

Date: 2026-08-25

## Status

Accepted

## Context

entire-view's original dashboard is organized as a fleet of branch lanes in a persistent master-detail layout. That model makes branches the owners of sessions and checkpoints. The underlying data does not support that ownership cleanly: one logical session can span multiple checkpoints; one checkpoint can contain segments from multiple sessions; the same checkpoint can be reachable from multiple branches after merges; a commit may carry more than one checkpoint; and the current `Session` read model represents a checkpoint-local segment, not a complete logical session.

The current entire.io repository dashboard was inspected across its overview, analytics, commits, commit detail, sessions, session detail, diff viewer, filter controls, and mobile layouts. It uses commits and logical sessions as primary objects, checkpoints as boundaries connecting them, and branches as context. That structure better matches the data and the questions entire-view should answer for one local repository.

Unlike entire.io, entire-view runs for exactly one local repository, has no account or organization scope, remains read-only, and has useful live local session state that the hosted dashboard does not emphasize.

## Decision

Replace the lane-first information architecture with a project-first dashboard.

### Domain model

- One Project maps to the repository where `entire-view` is running.
- Commit SHA, checkpoint ID, and session ID are repository-wide identities.
- A Commit has zero or more Checkpoints.
- A Checkpoint has zero or more Session Segments.
- A Session groups all Session Segments with the same session ID and may span multiple Checkpoints.
- A segment without a session ID receives a stable identity derived from its checkpoint ID and segment index. It is never merged heuristically.
- Branch and worktree reachability are context and filters. They do not create duplicate entities or analytics totals.

The checkpoint-local type currently named `Session` will become Session Segment in the domain vocabulary. Session will mean the complete logical interaction.

### Information architecture

The fixed project shell exposes these destinations:

- Overview (`/`)
- Analytics (`/analytics`)
- Commits (`/commits`)
- Commit detail (`/commits/:sha`)
- Sessions (`/sessions`)
- Session detail (`/sessions/:sessionId`)

Search and filter state belongs in URL parameters so views are linkable and browser back/forward behavior is reliable. Commits defaults to the checked-out branch; Overview, Analytics, and Sessions aggregate repository-wide with identity-based deduplication.

Repository switching, organizations, Home, Repositories, Dispatches, account controls, hosted settings, stars, sharing, and remote session-name editing are omitted. Trail data remains readable but is not forced into the primary UI.

### Pages and live work

- Overview shows deterministic local information: project identity, latest commit, live activity, recent commit/checkpoint activity, recent sessions, README introduction, recent changes, and local contributors.
- Analytics shows trustworthy local metrics only: checkpoints, logical sessions, messages and tool calls, tokens, changed files and lines, attribution, agent/model breakdowns, peak hours, weekday patterns, and session depth. Pull-request and hosted-only metrics are omitted.
- Commits includes complete selected-branch history, including ordinary commits without Entire data. Checkpoint and agent metadata appears where available.
- Sessions lists logical sessions. Live sessions appear first and update in real time. Exact session ID links live state to committed segments, allowing the same detail route to upgrade as checkpoints land.
- Commit and Session details use a central timeline with a sticky contextual sidebar for checkpoints, filters, changes, tokens, and attribution.

A live session detail may show current prompt, phase, turn, files touched, token usage, and timing without pretending a transcript exists. Pending checkpoints appear as timeline markers without an empty landing-commit panel.

### Transcript and token semantics

Each checkpoint stores a self-contained full-session transcript. Logical session detail therefore chooses one canonical newest finalized/fullest transcript and projects checkpoint and landing-commit markers into it. It never concatenates checkpoint transcripts. Commit detail may show only the segment relevant to that checkpoint.

Historical token metadata has mixed incremental and cumulative behavior. Logical-session and repository totals must normalize each session once and must not blindly sum checkpoint values. A total is labeled `Estimated` whenever available offsets cannot prove disjoint windows. Analytics exposes uncertainty rather than false precision.

Session display names are deterministic: the first meaningful user prompt, then recorded prompt or intent metadata, then a shortened session ID. A live session may use its latest prompt provisionally.

### Interaction and presentation

Adopt entire.io's compact repository layout and responsive behavior while retaining entire-view's dark-first semantic color system:

- collapsible project navigation on desktop;
- compact top bar and list rows;
- central page content with an optional sticky right sidebar;
- off-canvas navigation and contextual detail sheets on mobile;
- a reusable full-viewport diff dialog with file tree, unified/split modes, line wrapping, and full-screen mobile behavior; and
- flat dark surfaces with restrained lime, amber, blue, and cyan accents rather than decorative cockpit effects.

The UI remains read-only. Allowed conveniences include copying identifiers and safe resume commands, opening changed files in a configured editor, and exporting normalized recorded session data. Exports do not add arbitrary repository file contents.

### Loading, degradation, and delivery

Read models are bounded and incrementally loaded: recent Overview data, paginated or virtualized commit/session lists, date-windowed Analytics, and a virtualized transcript. Search and filtering run against local server read models rather than requiring all history in the browser.

One repository event stream invalidates affected read models across pages. Usable stale data remains visible while reconnecting. Partial or unfamiliar Entire data degrades locally on affected entities; technical detail belongs in an Info diagnostics drawer. Only failure to discover the repository blocks the application.

Deliver complete vertical slices in this order:

1. project shell and logical Sessions;
2. Commits;
3. Overview; and
4. Analytics.

Each slice replaces its old counterpart. There is no permanent compatibility route for the lane dashboard. A slice is complete only with typed reader contracts, reader/component tests, URL navigation, live-refresh coverage, keyboard/accessibility coverage, desktop/mobile Playwright verification, and a passing embedded-binary build.

## Consequences

- **Positive:** The UI matches the actual cardinalities of Entire data instead of treating branches or checkpoint-local segments as owners.
- **Positive:** The product follows the current entire.io interaction model while preserving the local-only advantages of live state, diagnostics, and safe editor/resume conveniences.
- **Positive:** Repository-wide totals and lists have explicit identities and deduplication rules.
- **Positive:** Uncertain historical token semantics and malformed data are represented honestly.
- **Negative:** This is not a frontend-only reskin. It requires new repository, commit-history, analytics, logical-session, and canonical-transcript read models.
- **Negative:** The existing Lane and checkpoint-local Session contracts require migration and their current aggregate token calculations cannot be reused as authoritative repository analytics.
- **Negative:** Some entire.io features cannot be reproduced from local data and are intentionally omitted rather than approximated.

## Reference

See [the entire.io dashboard reference](../entire-io-dashboard-reference.md) for the observed interface and its local adaptation boundaries.
