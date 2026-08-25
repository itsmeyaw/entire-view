import { useEffect, useState } from "react";
import { MenuIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, SquareStackIcon } from "lucide-react";
import type { LogicalSession, Project } from "@entire-view/lib";
import { fetchLogicalSessions, fetchProject } from "@/lib/api";
import { subscribeToSnapshots, type SubscribeToSnapshotsOptions, type SnapshotStreamHandle } from "@/lib/events";
import { Button } from "@/components/ui/button";

type SessionsResult = { sessions: LogicalSession[]; warnings: string[] };

export function ProjectShell({
  fetchProject: loadProject = fetchProject,
  fetchSessions: loadSessions = fetchLogicalSessions,
  subscribeToSnapshots: subscribe = subscribeToSnapshots,
  navigate = () => {},
}: {
  fetchProject?: () => Promise<Project>;
  fetchSessions?: () => Promise<SessionsResult>;
  subscribeToSnapshots?: (options: SubscribeToSnapshotsOptions) => SnapshotStreamHandle;
  navigate?: (path: string) => void;
}) {
  const [project, setProject] = useState<Project>();
  const [sessions, setSessions] = useState<LogicalSession[]>();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let active = true;
    Promise.all([loadProject(), loadSessions()]).then(([nextProject, nextSessions]) => {
      if (!active) return;
      setProject(nextProject);
      setSessions(nextSessions.sessions);
      setStale(false);
    }).catch(() => active && setStale(true));
    return () => { active = false; };
  }, [loadProject, loadSessions]);
  useEffect(() => {
    const stream = subscribe({ onSnapshot: () => {
      loadSessions().then((result) => { setSessions(result.sessions); setStale(false); }).catch(() => setStale(true));
    }, onStatus: (status) => { if (status === "reconnecting") setStale(true); } });
    return () => stream.close();
  }, [loadSessions, subscribe]);

  return <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
    <header className="flex h-13 items-center gap-3 border-b px-4">
      <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open Project navigation" onClick={() => setMobileOpen(true)}><MenuIcon /></Button>
      <SquareStackIcon className="size-4 text-primary" aria-hidden />
      <span className="truncate text-sm font-semibold">{project?.name ?? "Project"}</span>
      {stale && <span role="status" className="ml-auto text-xs text-muted-foreground">Showing stale content while reconnecting</span>}
    </header>
    {mobileOpen && <div className="fixed inset-0 z-20 bg-background/95 p-4 md:hidden" role="dialog" aria-modal="true" aria-label="Project navigation"><Button className="mb-4" onClick={() => setMobileOpen(false)}>Close navigation</Button><Navigation navigate={navigate} /></div>}
    <div className="flex min-w-0">
      <aside className={`hidden shrink-0 border-r md:block ${collapsed ? "w-14" : "w-64"}`}>
        <Button variant="ghost" size="icon" aria-label={collapsed ? "Expand Project navigation" : "Collapse Project navigation"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}</Button>
        {!collapsed && <Navigation navigate={navigate} />}
      </aside>
      <main className="min-w-0 flex-1 p-4 sm:p-6"><h1 className="text-xl font-semibold">Sessions</h1><p className="mt-1 text-sm text-muted-foreground">Repository-wide logical sessions</p><SessionList sessions={sessions} /></main>
    </div>
  </div>;
}

function Navigation({ navigate }: { navigate: (path: string) => void }) {
  return <nav aria-label="Project navigation" className="p-3"><a className="block rounded-md bg-accent px-3 py-2 text-sm font-medium" href="/sessions" onClick={(event) => { event.preventDefault(); navigate("/sessions"); }}>Sessions</a></nav>;
}

function SessionList({ sessions }: { sessions: LogicalSession[] | undefined }) {
  if (sessions === undefined) return <p className="mt-8 text-sm text-muted-foreground">Loading sessions…</p>;
  if (sessions.length === 0) return <p className="mt-8 text-sm text-muted-foreground">No committed sessions found.</p>;
  return <ul className="mt-6 divide-y rounded-lg border">{sessions.map((session) => <li key={session.id}><button type="button" aria-label={`session ${session.title}`} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-accent"><span className={`size-2 shrink-0 rounded-full ${session.degraded ? "bg-idle" : "bg-committed"}`} /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{session.title}</span><span className="block truncate text-xs text-muted-foreground">{session.agent ?? "Unknown agent"}{session.model ? ` · ${session.model}` : ""} · {session.checkpointCount} checkpoint{session.checkpointCount === 1 ? "" : "s"}{session.degraded ? " · limited metadata" : ""}</span></span></button></li>)}</ul>;
}
