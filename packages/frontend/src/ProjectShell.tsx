import { useEffect, useRef, useState } from "react";
import { MenuIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, SquareStackIcon } from "lucide-react";
import type { LogicalSession, Project } from "@entire-view/lib";
import { fetchLogicalSessions, fetchProject } from "@/lib/api";
import { subscribeToSnapshots, type SubscribeToSnapshotsOptions, type SnapshotStreamHandle } from "@/lib/events";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type SessionsResult = { sessions: LogicalSession[]; warnings: string[]; nextCursor?: string };
type FetchSessions = (input?: { cursor?: string }) => Promise<SessionsResult>;

export type ProjectShellProps = {
  fetchProject?: () => Promise<Project>;
  fetchSessions?: FetchSessions;
  subscribeToSnapshots?: (options: SubscribeToSnapshotsOptions) => SnapshotStreamHandle;
  navigate?: (path: string) => void;
};

export function ProjectShell({
  fetchProject: loadProject = fetchProject,
  fetchSessions: loadSessions = fetchLogicalSessions,
  subscribeToSnapshots: subscribe = subscribeToSnapshots,
  navigate = () => {},
}: ProjectShellProps) {
  const [project, setProject] = useState<Project>();
  const [sessions, setSessions] = useState<LogicalSession[]>();
  const [sessionWarnings, setSessionWarnings] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [stale, setStale] = useState(false);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let active = true;
    Promise.all([loadProject(), loadSessions()]).then(([nextProject, nextSessions]) => {
      if (!active) return;
      setProject(nextProject);
      setSessions(nextSessions.sessions);
      setSessionWarnings(nextSessions.warnings);
      setNextCursor(nextSessions.nextCursor);
      setStale(false);
    }).catch(() => active && setStale(true));
    return () => { active = false; };
  }, [loadProject, loadSessions]);
  useEffect(() => {
    const stream = subscribe({ onSnapshot: () => {
      loadSessions().then((result) => {
        setSessions(result.sessions);
        setSessionWarnings(result.warnings);
        setNextCursor(result.nextCursor);
        setStale(false);
      }).catch(() => setStale(true));
    }, onStatus: (status) => { if (status === "reconnecting") setStale(true); } });
    return () => stream.close();
  }, [loadSessions, subscribe]);
  const loadMore = () => {
    if (!nextCursor) return;
    loadSessions({ cursor: nextCursor }).then((result) => {
      setSessions((current) => [...(current ?? []), ...result.sessions]);
      setSessionWarnings((current) => [...current, ...result.warnings]);
      setNextCursor(result.nextCursor);
    }).catch(() => setStale(true));
  };

  return <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
    <header className="flex h-13 items-center gap-3 border-b px-4">
      <Dialog open={mobileOpen} modal onOpenChange={setMobileOpen}>
        <DialogTrigger render={<Button variant="ghost" size="icon" className="md:hidden" aria-label="Open Project navigation"><MenuIcon /></Button>} />
        <DialogPortal>
          <DialogBackdrop className="fixed inset-0 z-20 bg-black/40 md:hidden" />
          <DialogContent aria-modal="true" initialFocus={mobileCloseRef} className="fixed inset-y-0 left-0 z-30 w-72 max-w-[calc(100vw-2rem)] border-r bg-background p-4 shadow-2xl md:hidden">
            <DialogTitle className="sr-only">Project navigation</DialogTitle>
            <DialogClose render={<Button ref={mobileCloseRef} className="mb-4">Close Project navigation</Button>} />
            <Navigation navigate={navigate} onNavigate={() => setMobileOpen(false)} />
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <SquareStackIcon className="size-4 text-primary" aria-hidden />
      <span className="truncate text-sm font-semibold">{project?.name ?? "Project"}</span>
      {stale && <span role="status" className="ml-auto text-xs text-muted-foreground">Showing stale content while reconnecting</span>}
    </header>
    <div className="flex min-w-0">
      <aside className={`hidden shrink-0 border-r md:block ${collapsed ? "w-14" : "w-64"}`}>
        <Button variant="ghost" size="icon" aria-label={collapsed ? "Expand Project navigation" : "Collapse Project navigation"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}</Button>
        {!collapsed && <Navigation navigate={navigate} />}
      </aside>
      <main className="min-w-0 flex-1 p-4 sm:p-6"><h1 className="text-xl font-semibold">Sessions</h1><p className="mt-1 text-sm text-muted-foreground">Repository-wide logical sessions</p><SessionWarnings warnings={sessionWarnings} /><SessionList sessions={sessions} />{nextCursor && <Button className="mt-4" variant="outline" onClick={loadMore}>Load more sessions</Button>}</main>
    </div>
  </div>;
}

function Navigation({ navigate, onNavigate }: { navigate: (path: string) => void; onNavigate?: () => void }) {
  const activate = () => { navigate("/sessions"); onNavigate?.(); };
  return <nav aria-label="Project navigation" className="p-3"><a className="block rounded-md bg-accent px-3 py-2 text-sm font-medium" href="/sessions" onClick={(event) => { event.preventDefault(); activate(); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } }}>Sessions</a></nav>;
}

function SessionWarnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return <details className="mt-4 rounded-md border border-amber-500/30 px-3 py-2 text-sm" role="alert" aria-label="Session data warnings"><summary>Some session data could not be read</summary><ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">{warnings.slice(0, 3).map((warning) => <li key={warning}>{warning}</li>)}</ul></details>;
}

function branchContextLabel(session: LogicalSession): string | undefined {
  if (session.branchContexts.length === 0) return undefined;
  return session.branchContexts.map((context) => `${context.ref ?? "detached worktree"}${context.worktreePath ? " (worktree)" : ""}`).join(", ");
}

function SessionList({ sessions }: { sessions: LogicalSession[] | undefined }) {
  if (sessions === undefined) return <p className="mt-8 text-sm text-muted-foreground">Loading sessions…</p>;
  if (sessions.length === 0) return <p className="mt-8 text-sm text-muted-foreground">No committed sessions found.</p>;
  return <ul className="mt-6 divide-y rounded-lg border">{sessions.map((session) => {
    const branchContext = branchContextLabel(session);
    return <li key={session.id}><button type="button" aria-label={`session ${session.title}`} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-accent"><span className={`size-2 shrink-0 rounded-full ${session.status === "live" ? "bg-live live-dot" : "bg-committed"}`} aria-hidden /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{session.title}</span><span className="block truncate text-xs text-muted-foreground">{session.status === "live" ? "Live" : "Committed"}{session.degraded ? " · Degraded" : ""} · {session.agent ?? "Unknown agent"}{session.model ? ` · ${session.model}` : ""} · {session.checkpointCount} checkpoint{session.checkpointCount === 1 ? "" : "s"}</span>{branchContext && <span className="block truncate text-xs text-muted-foreground">Branch context: {branchContext}</span>}</span></button></li>;
  })}</ul>;
}
