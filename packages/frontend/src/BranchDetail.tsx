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
import { GitBranchIcon } from "lucide-react";
import { fetchBranchDetail as defaultFetchBranchDetail } from "@/lib/api";
import type {
  BranchDetail as BranchDetailData,
  Trail,
} from "@entire-view/lib";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
  /**
   * #7 live: an opaque key that, when it changes, forces a re-fetch so an OPEN
   * branch follows new commits as they arrive over SSE. The Dashboard derives it
   * from the selected branch's latest checkpoint / live turn, so a commit/push
   * on this branch re-fetches without remounting. Unset preserves a single fetch.
   */
  refreshKey?: string;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; detail: BranchDetailData }
  | { status: "error"; message: string };

export function BranchDetail({
  branch,
  fetchBranchDetail = defaultFetchBranchDetail,
  refreshKey,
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
    // #7 live: `refreshKey` in the deps re-runs the fetch when new commits land.
  }, [branch, fetchBranchDetail, refreshKey]);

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
      <div className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
        <header className="flex flex-col gap-2 border-b border-border/50 pb-5">
          <div className="flex items-center gap-2">
            <GitBranchIcon className="size-4 text-muted-foreground" />
            <h2 className="text-lg font-semibold tracking-tight">
              {detail.branch}
            </h2>
          </div>
          {detail.base && (
            <p className="text-xs text-muted-foreground">
              {aheadCount} commit{aheadCount === 1 ? "" : "s"} ahead of{" "}
              <span className="font-mono text-foreground/80">
                {detail.base}
              </span>
            </p>
          )}
        </header>

        <section aria-label="Aggregate stats" className="grid grid-cols-3 gap-3">
          <StatCard
            label="Total tokens"
            value={totalTokens.toLocaleString("en-US")}
          />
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
              <ScrollArea className="max-h-96">
                <ol className="flex flex-col">
                  {detail.timeline.map((entry, i) => (
                    <li
                      key={
                        entry.kind === "checkpoint"
                          ? `cp-${entry.checkpoint.id}-${i}`
                          : `commit-${entry.commit.sha}-${i}`
                      }
                      className="relative flex gap-3 pb-3 pl-1 last:pb-0"
                    >
                      {/* Timeline spine + node. */}
                      <div className="relative flex flex-col items-center">
                        <span
                          className={`mt-1.5 size-2 shrink-0 rounded-full ring-2 ring-background ${
                            entry.kind === "checkpoint"
                              ? "bg-committed"
                              : "bg-muted-foreground"
                          }`}
                        />
                        {i < detail.timeline.length - 1 && (
                          <span className="w-px flex-1 bg-border" />
                        )}
                      </div>
                      {entry.kind === "checkpoint" ? (
                        <div
                          data-kind="checkpoint"
                          className="flex min-w-0 flex-1 flex-wrap items-baseline gap-2"
                        >
                          <Badge
                            variant="outline"
                            className="border-committed/30 bg-committed/10 text-committed"
                          >
                            checkpoint
                          </Badge>
                          <span className="font-mono text-xs text-muted-foreground">
                            {entry.checkpoint.shortId ?? entry.checkpoint.id}
                          </span>
                          {entry.checkpoint.createdAt && (
                            <span className="ml-auto font-mono text-[0.6875rem] text-muted-foreground/70">
                              {entry.checkpoint.createdAt}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div
                          data-kind="commit"
                          className="flex min-w-0 flex-1 flex-wrap items-baseline gap-2"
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

        {detail.trail && <TrailSection trail={detail.trail} />}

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
    <Card
      size="sm"
      className="border-border/60 bg-card/60 transition-colors hover:border-border"
    >
      <CardContent className="flex flex-col gap-1.5">
        <span className="text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
          {value}
        </span>
      </CardContent>
    </Card>
  );
}

/** Map a risk label to a Badge variant (generic — no per-runner customization). */
function riskVariant(
  risk: string,
): "default" | "secondary" | "destructive" | "outline" {
  switch (risk.toLowerCase()) {
    case "high":
    case "critical":
      return "destructive";
    case "medium":
    case "moderate":
      return "default";
    default:
      return "secondary";
  }
}

/**
 * Trail section (#8) — renders the branch's per-branch runner outputs (summary,
 * risk, review findings, security notes) generically. Rendered ONLY when a
 * trail is present; the parent omits it entirely otherwise (no empty shell).
 * Review findings live in a Collapsible so a long list stays compact by default.
 */
function TrailSection({ trail }: { trail: Trail }) {
  const findings = trail.reviewFindings ?? [];
  const notes = trail.securityNotes ?? [];

  return (
    <Card data-testid="branch-trail">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Trail</CardTitle>
          {trail.status && (
            <Badge variant="outline" className="font-mono">
              {trail.status}
            </Badge>
          )}
          {trail.risk && (
            <Badge variant={riskVariant(trail.risk)} className="ml-auto">
              risk: {trail.risk}
            </Badge>
          )}
        </div>
        {trail.title && <CardDescription>{trail.title}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {trail.summary && (
          <p className="text-sm whitespace-pre-wrap">{trail.summary}</p>
        )}

        {findings.length > 0 && (
          <>
            <Separator />
            <Collapsible defaultOpen>
              <CollapsibleTrigger className="text-sm font-medium">
                Review findings ({findings.length})
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="mt-2 flex flex-col gap-2">
                  {findings.map((f, i) => (
                    <li
                      key={i}
                      className="flex flex-col gap-0.5 rounded-md border p-2"
                    >
                      <div className="flex items-baseline gap-2">
                        {f.severity && (
                          <Badge
                            variant={riskVariant(f.severity)}
                            className="shrink-0"
                          >
                            {f.severity}
                          </Badge>
                        )}
                        {f.title && (
                          <span className="text-sm font-medium">{f.title}</span>
                        )}
                        {f.filePath && (
                          <span className="ml-auto font-mono text-xs text-muted-foreground">
                            {f.filePath}
                          </span>
                        )}
                      </div>
                      {f.body && (
                        <p className="text-xs whitespace-pre-wrap text-muted-foreground">
                          {f.body}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}

        {notes.length > 0 && (
          <>
            <Separator />
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">Security notes</span>
              <ul className="flex list-disc flex-col gap-0.5 pl-5">
                {notes.map((n, i) => (
                  <li key={i} className="text-xs text-muted-foreground">
                    {n}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
