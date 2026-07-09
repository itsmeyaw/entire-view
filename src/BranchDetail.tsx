/**
 * Branch detail panel (Seam 3) — #4.
 *
 * The "detail" half of the master–detail layout for a BRANCH selection. Fetches
 * `GET /api/branch/:branch` (via an injectable `fetchBranchDetail` prop so tests
 * drive it without network I/O) and renders, using shadcn UI primitives:
 *   - aggregate stats (total tokens, files touched, session count) as Cards,
 *   - the commits ahead of base with their messages as a Table,
 *   - a timeline interleaving the branch's checkpoints and commits in a
 *     ScrollArea, with Badges for kind + checkpoint ids.
 *
 * Re-fetches whenever `branch` changes. Kept a self-contained component so #5's
 * `<SessionDetail>` can live beside it and swap into the same detail pane.
 */

import { useEffect, useState } from "react";
import { fetchBranchDetail as defaultFetchBranchDetail } from "@/lib/api";
import type { BranchDetail as BranchDetailData } from "@/shared/snapshot";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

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
        className="flex h-full w-full items-center justify-center gap-2 p-6 text-sm text-muted-foreground"
      >
        <Spinner />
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
  const aheadCount = detail.commitsAhead.length;

  return (
    <ScrollArea data-testid="branch-detail" className="h-full w-full">
      <div className="flex flex-col gap-6 p-6">
        <header className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{detail.branch}</h2>
          {detail.base && (
            <p className="text-xs text-muted-foreground">
              {aheadCount} commit{aheadCount === 1 ? "" : "s"} ahead of{" "}
              <span className="font-mono">{detail.base}</span>
            </p>
          )}
        </header>

        <section aria-label="Aggregate stats" className="grid grid-cols-3 gap-3">
          <StatCard label="Total tokens" value={totalTokens.toLocaleString()} />
          <StatCard
            label="Files touched"
            value={String(detail.stats.filesTouchedCount)}
          />
          <StatCard label="Sessions" value={String(detail.stats.sessionCount)} />
        </section>

        <Card>
          <CardHeader>
            <CardTitle>Commits ahead of base</CardTitle>
            <CardDescription>
              {aheadCount} commit{aheadCount === 1 ? "" : "s"} ahead
              {detail.base ? ` of ${detail.base}` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {aheadCount === 0 ? (
              <p className="text-xs text-muted-foreground">No commits ahead.</p>
            ) : (
              <Table aria-label="Commits ahead">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-24">Commit</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead className="text-right">Checkpoint</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.commitsAhead.map((c) => (
                    <TableRow key={c.sha}>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {c.shortSha}
                      </TableCell>
                      <TableCell className="text-sm whitespace-normal">
                        {c.subject}
                      </TableCell>
                      <TableCell className="text-right">
                        {c.checkpointId ? (
                          <Badge variant="outline" className="font-mono">
                            {c.checkpointId}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            —
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Timeline</CardTitle>
            <CardDescription>
              Checkpoints and commits, newest first
            </CardDescription>
          </CardHeader>
          <CardContent>
            {detail.timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No timeline entries.
              </p>
            ) : (
              <ScrollArea className="max-h-72">
                <ol className="flex flex-col">
                  {detail.timeline.map((entry, i) => (
                    <li
                      key={
                        entry.kind === "checkpoint"
                          ? `cp-${entry.checkpoint.id}-${i}`
                          : `commit-${entry.commit.sha}-${i}`
                      }
                    >
                      {i > 0 && <Separator />}
                      {entry.kind === "checkpoint" ? (
                        <div
                          data-kind="checkpoint"
                          className="flex items-baseline gap-2 py-2"
                        >
                          <Badge variant="secondary">checkpoint</Badge>
                          <span className="font-mono text-xs text-muted-foreground">
                            {entry.checkpoint.shortId ?? entry.checkpoint.id}
                          </span>
                          {entry.checkpoint.createdAt && (
                            <span className="ml-auto text-xs text-muted-foreground">
                              {entry.checkpoint.createdAt}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div
                          data-kind="commit"
                          className="flex items-baseline gap-2 py-2"
                        >
                          <Badge variant="outline">commit</Badge>
                          <span className="font-mono text-xs text-muted-foreground">
                            {entry.commit.shortSha}
                          </span>
                          <span className="text-sm">{entry.commit.subject}</span>
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </ScrollArea>
            )}
          </CardContent>
        </Card>

        {detail.warnings && detail.warnings.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-destructive">Warnings</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-0.5">
                {detail.warnings.map((w, i) => (
                  <li key={i} className="text-xs text-destructive">
                    {w}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>
    </ScrollArea>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-lg font-semibold tabular-nums">{value}</span>
      </CardContent>
    </Card>
  );
}
