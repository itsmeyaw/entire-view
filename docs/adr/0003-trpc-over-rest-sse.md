# 3. Adopt tRPC for the client/server contract (replacing hand-written REST + SSE)

Date: 2026-07-11

## Status

Accepted

## Context

The server exposed hand-written REST routes (`/api/snapshot`, `/api/branch/:b`,
`/api/session/:id/:i`, `/api/commit/:id`, `/api/open-file`) plus an SSE stream
(`/api/events`). The frontend consumed them through hand-maintained clients
(`lib/api.ts`, `lib/events.ts`) that duplicated each route's URL shape and cast
responses to types from the shared contract. Types and wire format were kept in
sync by hand; there was no compile-time guarantee the client and server agreed.

## Decision

Replace REST + SSE with a tRPC router. The server defines `AppRouter`; the
frontend imports it **type-only** (`import type { AppRouter }`) and uses a
vanilla `createTRPCClient<AppRouter>()` (no TanStack Query) injected as a prop,
preserving the existing test-by-injection pattern. Endpoints map to:
`snapshot` / `branch` / `session` / `landingCommit` queries, `openFile`
mutation, and `onSnapshot` **subscription** (an async generator over SSE,
replacing `/api/events`). Zod validates **inputs only** (the few small
arguments); output types flow via tRPC inference from the reader's return types,
so the 700-line hand-written contract in `@entire-view/lib` is unchanged.
`landingCommit` returns `LandingCommit | null` (absence is a normal fail-soft
outcome, not an error), matching the reader's philosophy.

## Consequences

- **Positive:** End-to-end type safety with no hand-maintained client; a
  contract change is a compile error, not a runtime surprise. One paradigm for
  request/response and streaming.
- **Negative:** Introduces a build-time type edge from `frontend` to `server`
  (the `AppRouter` import), where previously the two shared only `lib` and never
  referenced each other. The connection-status indicator (previously derived
  from `EventSource` open/error) is re-implemented on tRPC subscription
  callbacks.
- **Rejected:** A contract-first router type in `lib` (keeps `server` a leaf)
  was rejected as fighting tRPC's implementation-first inference; keeping REST
  was rejected because it forgoes the type-safety that motivated the change.
