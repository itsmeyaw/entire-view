/**
 * Branch detail panel (Seam 3) — #4.
 *
 * The "detail" half of the master–detail layout for a BRANCH selection. Fetches
 * `GET /api/branch/:branch` (via an injectable `fetchBranchDetail` prop so tests
 * drive it without network I/O) and renders:
 *   - aggregate stats (total tokens, files touched, session count),
 *   - the commits ahead of base with their messages,
 *   - a timeline interleaving the branch's checkpoints and commits.
 *
 * Re-fetches whenever `branch` changes. Kept a self-contained component so #5's
 * `<SessionDetail>` can live beside it and swap into the same detail pane.
 */

import { useEffect, useState } from "react";
import { fetchBranchDetail as defaultFetchBranchDetail } from "@/lib/api";
import type { BranchDetail as BranchDetailData } from "@/shared/snapshot";

export interface BranchDetailProps {
  /** The branch to show detail for. */
  branch: string;
  /** Detail source; defaults to the real `/api/branch/:branch` client. */
  fetchBranchDetail?: (branch: string) => Promise<BranchDetailData>;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; detail: BranchDetailData }
  | { status: "error"; message: string };

export function BranchDetail({
  branch,
  fetchBranchDetail = defaultFetchBranchDetail,
}: BranchDetailProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    fetchBranchDetail(branch)
      .then((detail) => {
        if (!cancelled) setState({ status: "ready", detail });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [branch, fetchBranchDetail]);

  if (state.status === "loading") {
    return (
      <div
        data-testid="branch-detail"
        className="flex h-full w-full items-center justify-center p-6 text-sm text-muted-foreground"
      >
        Loading branch detail…
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div
        data-testid="branch-detail"
        className="flex h-full w-full items-center justify-center p-6 text-sm text-destructive"
      >
        Failed to load branch detail: {state.message}
      </div>
    );
  }

  const { detail } = state;
  const t = detail.stats.totalTokens;
  const totalTokens =
    t.inputTokens +
    t.cacheCreationTokens +
    t.cacheReadTokens +
    t.outputTokens;

  return (
    <div
      data-testid="branch-detail"
      className="flex h-full w-full flex-col gap-6 overflow-auto p-6"
    >
      <header className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">{detail.branch}</h2>
        {detail.base && (
          <p className="text-xs text-muted-foreground">
            {detail.commitsAhead.length} commit
            {detail.commitsAhead.length === 1 ? "" : "s"} ahead of{" "}
            <span className="font-mono">{detail.base}</span>
          </p>
        )}
      </header>

      <section aria-label="Aggregate stats" className="grid grid-cols-3 gap-3">
        <Stat label="Total tokens" value={totalTokens.toLocaleString()} />
        <Stat
          label="Files touched"
          value={String(detail.stats.filesTouchedCount)}
        />
        <Stat label="Sessions" value={String(detail.stats.sessionCount)} />
      </section>

      <section aria-label="Commits ahead" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Commits ahead of base</h3>
        {detail.commitsAhead.length === 0 ? (
          <p className="text-xs text-muted-foreground">No commits ahead.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {detail.commitsAhead.map((c) => (
              <li
                key={c.sha}
                className="flex items-baseline gap-2 border-b border-border py-1"
              >
                <span className="font-mono text-xs text-muted-foreground">
                  {c.shortSha}
                </span>
                <span className="text-sm">{c.subject}</span>
                {c.checkpointId && (
                  <span className="ml-auto font-mono text-xs text-muted-foreground">
                    {c.checkpointId}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Timeline" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Timeline</h3>
        {detail.timeline.length === 0 ? (
          <p className="text-xs text-muted-foreground">No timeline entries.</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {detail.timeline.map((entry, i) =>
              entry.kind === "checkpoint" ? (
                <li
                  key={`cp-${entry.checkpoint.id}-${i}`}
                  data-kind="checkpoint"
                  className="flex items-baseline gap-2 py-1"
                >
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    checkpoint
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {entry.checkpoint.shortId ?? entry.checkpoint.id}
                  </span>
                  {entry.checkpoint.createdAt && (
                    <span className="ml-auto text-xs text-muted-foreground">
                      {entry.checkpoint.createdAt}
                    </span>
                  )}
                </li>
              ) : (
                <li
                  key={`commit-${entry.commit.sha}-${i}`}
                  data-kind="commit"
                  className="flex items-baseline gap-2 py-1"
                >
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    commit
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {entry.commit.shortSha}
                  </span>
                  <span className="text-sm">{entry.commit.subject}</span>
                </li>
              ),
            )}
          </ol>
        )}
      </section>

      {detail.warnings && detail.warnings.length > 0 && (
        <section aria-label="Warnings" className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-destructive">Warnings</h3>
          <ul className="flex flex-col gap-0.5">
            {detail.warnings.map((w, i) => (
              <li key={i} className="text-xs text-destructive">
                {w}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded border border-border p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
    </div>
  );
}
