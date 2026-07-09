/**
 * DiffView — SEAM 3 (#6).
 *
 * Renders the touched-file diffs of a checkpoint's LANDING COMMIT with
 * added/removed lines formatted specially (green/red, with +/- markers), in the
 * context of the entire story. Built from shadcn primitives (Card, Badge) so it
 * stays cohesive with the rest of the UI and does not collide with #9's
 * SessionDetail conveniences.
 *
 * This is deliberately a SCOPED diff view (the files a single landing commit
 * touched), NOT a general diff explorer.
 */

import type { DiffLine, FileDiff } from "@/shared/snapshot";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export interface DiffViewProps {
  /** Per-file structured diffs to render. */
  files: FileDiff[];
}

/** Background/text treatment per line kind. */
const LINE_CLASS: Record<DiffLine["kind"], string> = {
  added:
    "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 before:content-['+']",
  removed:
    "bg-rose-500/10 text-rose-700 dark:text-rose-300 before:content-['-']",
  context: "text-muted-foreground before:content-['\\00a0']",
};

const STATUS_LABEL: Record<FileDiff["status"], string> = {
  added: "added",
  deleted: "deleted",
  modified: "modified",
  renamed: "renamed",
};

export function DiffView({ files }: DiffViewProps) {
  if (files.length === 0) {
    return (
      <p className="p-2 text-xs text-muted-foreground">No file changes.</p>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="diff-view">
      {files.map((file) => (
        <FileDiffCard key={file.path} file={file} />
      ))}
    </div>
  );
}

function FileDiffCard({ file }: { file: FileDiff }) {
  return (
    <Card size="sm" data-testid={`diff-file-${file.path}`}>
      <CardHeader className="flex-row items-center gap-2">
        <CardTitle className="truncate font-mono text-xs">
          {file.oldPath && file.oldPath !== file.path ? (
            <span>
              {file.oldPath} <span className="text-muted-foreground">→</span>{" "}
              {file.path}
            </span>
          ) : (
            file.path
          )}
        </CardTitle>
        <Badge variant="outline" className="ml-1">
          {STATUS_LABEL[file.status]}
        </Badge>
        <span
          data-testid={`diff-stat-${file.path}`}
          className="ml-auto flex items-center gap-2 font-mono text-[0.625rem]"
        >
          <span className="text-emerald-600 dark:text-emerald-400">
            {`+${file.addedLines}`}
          </span>
          <span className="text-rose-600 dark:text-rose-400">
            {`-${file.removedLines}`}
          </span>
        </span>
      </CardHeader>
      <CardContent className="px-0">
        {file.binary ? (
          <p className="px-3 text-xs text-muted-foreground">
            Binary file not shown.
          </p>
        ) : (
          <div className="overflow-x-auto">
            {file.hunks.map((hunk, hi) => (
              <div key={hi}>
                <div className="bg-muted/40 px-3 py-1 font-mono text-[0.625rem] text-muted-foreground">
                  {hunk.header}
                </div>
                <pre className="m-0 p-0 text-xs leading-relaxed">
                  {hunk.lines.map((line, li) => (
                    <div
                      key={li}
                      data-diff-line={line.kind}
                      className={`px-3 font-mono whitespace-pre-wrap before:mr-2 before:inline-block before:w-2 before:text-muted-foreground ${LINE_CLASS[line.kind]}`}
                    >
                      {line.content}
                    </div>
                  ))}
                </pre>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
