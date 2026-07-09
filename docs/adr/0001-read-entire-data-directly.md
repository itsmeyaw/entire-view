# 1. Read `entire` data directly instead of shelling out to the CLI

Date: 2026-07-09

## Status

Accepted

## Context

entire-view needs the data `entire` produces: live session state, committed
checkpoints (transcripts, token usage, files touched, attribution), and the
git commits that work landed in. There are two ways to get it:

1. **Shell out to the `entire` CLI** (`entire session`, `entire checkpoint`,
   `entire status`, …) and parse the output. This is the "supported interface."
   But per the CLI's own README, most commands render human-formatted / TUI
   output and few advertise a `--json` mode, so parsing would be brittle. It
   also requires the `entire` binary to be installed and on PATH.
2. **Read the git branches and `.git` files directly** — the
   `entire/checkpoints/v1` branch tree (sharded checkpoint metadata +
   `full.jsonl` transcripts), `.git/entire-sessions/*.json` for live state, and
   commit trailers (`Entire-Checkpoint`, `Entire-Session`, `Entire-Attribution`).
   No dependency on the `entire` binary.

The on-disk/in-git format is documented in
`entire-cli/docs/architecture/sessions-and-checkpoints.md` and is explicitly
**versioned** (`entire/checkpoints/v1`, a `checkpoint_version` policy, ULID vs.
12-hex ID formats), i.e. it is expected to evolve.

## Decision

entire-view reads git and `.git`/`.entire` files **directly**. It does not
depend on the `entire` binary being installed.

## Consequences

- **Positive:** No runtime dependency on `entire`; works on any repo that has
  the data, at any `entire` version the reader understands. Full control over
  what we surface and how (structured data, not scraped text). Cheaper and more
  reliable for bulk data like transcripts than parsing CLI output.
- **Negative:** We couple to entire's on-disk format, which is versioned and
  will drift. We must track the `v1` layout (and future versions), tolerate
  both ULID and 12-hex checkpoint IDs, handle chunked transcripts
  (`full.jsonl.001`) and the compact-transcript offset semantics, and degrade
  gracefully when we encounter a format we don't recognize.
- **Mitigation:** Treat the reader as a versioned adapter over the documented
  format; fail soft (show what we can, flag what we can't) rather than crash on
  unfamiliar data. Revisit this decision if `entire` ships a stable machine
  interface (`--json`) that covers our needs.
