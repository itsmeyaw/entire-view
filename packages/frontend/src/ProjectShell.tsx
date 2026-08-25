import { useEffect, useRef, useState } from "react";
import { CircleHelpIcon, CopyIcon, MenuIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, SquareStackIcon } from "lucide-react";
import type { LogicalSession, Project, ProjectDiagnostics } from "@entire-view/lib";
import { fetchDiagnostics, fetchLogicalSessions, fetchProject, type LogicalSessionsRequest } from "@/lib/api";
import { subscribeToProjectChanges, type ProjectChangeStreamOptions, type SubscribeToSnapshotsOptions, type SnapshotStreamHandle } from "@/lib/events";
import { copyText } from "@/lib/clipboard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type SessionsResult = { sessions: LogicalSession[]; warnings: string[]; nextCursor?: string };
type FetchSessions = (input?: LogicalSessionsRequest) => Promise<SessionsResult>;

export type ProjectShellProps = {
  fetchProject?: () => Promise<Project>;
  fetchSessions?: FetchSessions;
  fetchDiagnostics?: () => Promise<ProjectDiagnostics>;
  subscribeToSnapshots?: (options: SubscribeToSnapshotsOptions) => SnapshotStreamHandle;
  subscribeToProjectChanges?: (options: ProjectChangeStreamOptions) => SnapshotStreamHandle;
  locationSearch?: string;
  navigate?: (path: string) => void;
};

function parseLogicalSessionsQuery(search: string): LogicalSessionsRequest {
  const params = new URLSearchParams(search);
  const query: LogicalSessionsRequest = {};
  const value = (name: string) => params.get(name)?.trim() || undefined;
  const values = (name: string) => params.getAll(name).map((item) => item.trim()).filter(Boolean);
  const text = value("q");
  const cursor = value("cursor");
  const branches = values("branch");
  const agents = values("agent");
  const models = values("model");
  if (text) query.search = text;
  if (cursor) query.cursor = cursor;
  if (branches.length) query.branches = branches;
  if (agents.length) query.agents = agents;
  if (models.length) query.models = models;
  return query;
}

function serializeLogicalSessionsQuery(query: LogicalSessionsRequest): string {
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  for (const branch of query.branches ?? []) params.append("branch", branch);
  for (const agent of query.agents ?? []) params.append("agent", agent);
  for (const model of query.models ?? []) params.append("model", model);
  if (query.cursor) params.set("cursor", query.cursor);
  const text = params.toString();
  return text ? `?${text}` : "";
}

function withoutLoadedCursor(query: LogicalSessionsRequest): LogicalSessionsRequest {
  const { cursor: _, ...filters } = query;
  return filters;
}

async function restoreLogicalSessionPages(loadSessions: FetchSessions, query: LogicalSessionsRequest): Promise<SessionsResult> {
  const loadedThrough = query.cursor;
  let request = withoutLoadedCursor(query);
  const sessions: LogicalSession[] = [];
  const warnings: string[] = [];
  while (true) {
    const result = await loadSessions(request);
    sessions.push(...result.sessions);
    warnings.push(...result.warnings);
    if (!loadedThrough || result.sessions.some((session) => session.id === loadedThrough) || !result.nextCursor) {
      return { sessions, warnings, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
    }
    request = { ...withoutLoadedCursor(query), cursor: result.nextCursor };
  }
}

function listValues(value: FormDataEntryValue | null): string[] | undefined {
  const values = String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  return values.length ? values : undefined;
}

export function ProjectShell({
  fetchProject: loadProject = fetchProject,
  fetchSessions: loadSessions = fetchLogicalSessions,
  fetchDiagnostics: loadDiagnostics = fetchDiagnostics,
  subscribeToSnapshots: legacySubscribe,
  subscribeToProjectChanges: subscribeChanges = subscribeToProjectChanges,
  locationSearch = window.location.search,
  navigate = () => {},
}: ProjectShellProps) {
  const [project, setProject] = useState<Project>();
  const [sessions, setSessions] = useState<LogicalSession[]>();
  const [sessionWarnings, setSessionWarnings] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [connection, setConnection] = useState<"connected" | "reconnecting" | "unavailable">("connected");
  const [diagnostics, setDiagnostics] = useState<ProjectDiagnostics>();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const sessionRequest = useRef(0);
  useEffect(() => {
    let active = true;
    const request = ++sessionRequest.current;
    const query = parseLogicalSessionsQuery(locationSearch);
    Promise.all([loadProject(), restoreLogicalSessionPages(loadSessions, query)]).then(([nextProject, nextSessions]) => {
      if (!active || request !== sessionRequest.current) return;
      setProject(nextProject);
      setSessions(nextSessions.sessions);
      setSessionWarnings(nextSessions.warnings);
      setNextCursor(nextSessions.nextCursor);
     }).catch(() => active && setConnection("reconnecting"));
    return () => { active = false; };
  }, [loadProject, loadSessions, locationSearch]);
  useEffect(() => { loadDiagnostics().then(setDiagnostics).catch(() => undefined); }, [loadDiagnostics]);
  useEffect(() => {
    if (!legacySubscribe) return;
    let active = true;
    const stream = legacySubscribe({ onSnapshot: () => {
      if (!active) return;
      const request = ++sessionRequest.current;
      restoreLogicalSessionPages(loadSessions, parseLogicalSessionsQuery(locationSearch)).then((result) => {
        if (!active || request !== sessionRequest.current) return;
        setSessions(result.sessions);
        setSessionWarnings(result.warnings);
        setNextCursor(result.nextCursor);
       }).catch(() => setConnection("reconnecting"));
     }, onStatus: (status) => { if (status === "reconnecting") setConnection("reconnecting"); } });
     return () => { active = false; stream.close(); };
  }, [legacySubscribe, loadSessions, locationSearch]);
  useEffect(() => {
    let active = true;
    const stream = subscribeChanges({
      onChange: (change) => {
        if (!change.scopes.includes("sessions")) return;
        const request = ++sessionRequest.current;
        restoreLogicalSessionPages(loadSessions, parseLogicalSessionsQuery(locationSearch)).then((result) => {
          if (!active || request !== sessionRequest.current) return;
          setSessions(result.sessions); setSessionWarnings(result.warnings); setNextCursor(result.nextCursor); setConnection("connected");
        }).catch(() => { if (active && request === sessionRequest.current) setConnection("reconnecting"); });
      },
      onStatus: (status) => { const next = status === "unavailable" ? "unavailable" : status === "connected" ? "connected" : "reconnecting"; setConnection(next); },
    });
    return () => { active = false; stream.close(); };
  }, [loadSessions, locationSearch, subscribeChanges]);
  const loadMore = () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const request = ++sessionRequest.current;
    const query = parseLogicalSessionsQuery(locationSearch);
    loadSessions({ ...withoutLoadedCursor(query), cursor: nextCursor }).then((result) => {
      if (request !== sessionRequest.current) return;
      setSessions((current) => [...(current ?? []), ...result.sessions]);
      setSessionWarnings((current) => [...current, ...result.warnings]);
      setNextCursor(result.nextCursor);
      const loadedThrough = result.sessions.at(-1)?.id;
      if (loadedThrough) navigate(`/sessions${serializeLogicalSessionsQuery({ ...withoutLoadedCursor(query), cursor: loadedThrough })}`);
    }).catch(() => { if (request === sessionRequest.current) setConnection("reconnecting"); }).finally(() => setLoadingMore(false));
  };
  const query = parseLogicalSessionsQuery(locationSearch);
  const updateQuery = (next: LogicalSessionsRequest) => navigate(`/sessions${serializeLogicalSessionsQuery(next)}`);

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
       <span role="status" aria-live="polite" className="ml-auto text-xs text-muted-foreground">{connection === "connected" ? "Connected" : connection === "unavailable" ? "Connection unavailable; showing cached content" : "Showing stale content while reconnecting"}</span>
       <Dialog open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen}>
         <DialogTrigger render={<Button variant="ghost" size="icon" aria-label="Open diagnostics"><CircleHelpIcon /></Button>} />
         <DialogPortal><DialogBackdrop className="fixed inset-0 z-20 bg-black/40" /><DialogContent className="fixed inset-y-0 right-0 z-30 w-full max-w-md overflow-y-auto border-l bg-background p-5 shadow-2xl" aria-describedby="diagnostics-description"><DialogTitle>Project diagnostics</DialogTitle><p id="diagnostics-description" className="mt-1 text-sm text-muted-foreground">Read-only connection and data-quality details.</p><Diagnostics diagnostics={diagnostics} /></DialogContent></DialogPortal>
       </Dialog>
    </header>
    <div className="flex min-w-0">
      <aside className={`hidden shrink-0 border-r md:block ${collapsed ? "w-14" : "w-64"}`}>
        <Button variant="ghost" size="icon" aria-label={collapsed ? "Expand Project navigation" : "Collapse Project navigation"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}</Button>
        {!collapsed && <Navigation navigate={navigate} />}
      </aside>
        <main className="min-w-0 flex-1 p-4 sm:p-6"><h1 className="text-xl font-semibold">Sessions</h1><p className="mt-1 text-sm text-muted-foreground">Repository-wide logical sessions</p><SessionQueryControls query={query} onChange={updateQuery} /><SessionWarnings warnings={sessionWarnings} /><SessionList sessions={sessions} navigate={navigate} />{nextCursor && <Button className="mt-4" variant="outline" disabled={loadingMore} onClick={loadMore}>Load more sessions</Button>}</main>
    </div>
  </div>;
}

function Diagnostics({ diagnostics }: { diagnostics?: ProjectDiagnostics }) {
  if (!diagnostics) return <p className="mt-6 text-sm text-muted-foreground">Loading diagnostics…</p>;
  const entries = [["Repository", diagnostics.repoPath], ["Remote", diagnostics.remote], ["Branch", diagnostics.branch], ["Formats", diagnostics.formatVersions.join(", ") || "None detected"], ["Last refresh", diagnostics.refresh.lastRefreshedAt]];
  return <div className="mt-6 space-y-5 text-sm"><dl className="space-y-3">{entries.map(([label, value]) => value ? <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="flex gap-2 break-all"><span>{value}</span>{label === "Repository" && <Button size="icon" variant="ghost" aria-label="Copy repository path" onClick={() => void copyText(value)}><CopyIcon /></Button>}</dd></div> : null)}</dl><section><h2 className="font-medium">Worktrees</h2><ul className="mt-2 space-y-1 text-muted-foreground">{diagnostics.worktrees.map((worktree) => <li key={worktree.path}>{worktree.branch ?? "detached"}: {worktree.path}</li>)}</ul></section><section><h2 className="font-medium">Warnings</h2>{diagnostics.warnings.length ? <ul className="mt-2 space-y-2">{diagnostics.warnings.map((warning, index) => <li key={`${warning.message}-${index}`} className="rounded border border-amber-500/30 p-2"><span>{warning.message}</span>{warning.identifiers.map((identifier) => <Button key={identifier} size="sm" variant="ghost" className="ml-1" onClick={() => void copyText(identifier)}>Copy {identifier}</Button>)}</li>)}</ul> : <p className="mt-2 text-muted-foreground">No data-quality warnings.</p>}</section></div>;
}

function Navigation({ navigate, onNavigate }: { navigate: (path: string) => void; onNavigate?: () => void }) {
  const activate = () => { navigate("/sessions"); onNavigate?.(); };
  return <nav aria-label="Project navigation" className="p-3"><a className="block rounded-md bg-accent px-3 py-2 text-sm font-medium" href="/sessions" onClick={(event) => { event.preventDefault(); activate(); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } }}>Sessions</a></nav>;
}

function SessionWarnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return <details className="mt-4 rounded-md border border-amber-500/30 px-3 py-2 text-sm" role="alert" aria-label="Session data warnings"><summary>Some session data could not be read</summary><ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">{warnings.slice(0, 3).map((warning) => <li key={warning}>{warning}</li>)}</ul></details>;
}

function SessionQueryControls({ query, onChange }: { query: LogicalSessionsRequest; onChange: (query: LogicalSessionsRequest) => void }) {
  return <form key={serializeLogicalSessionsQuery(query)} className="mt-5 grid gap-3 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const search = String(values.get("search") ?? "").trim() || undefined;
    onChange({ search, branches: listValues(values.get("branches")), agents: listValues(values.get("agents")), models: listValues(values.get("models")) });
  }}>
    <label className="grid gap-1 text-sm">Search Sessions<input className="h-9 min-w-0 rounded-md border bg-background px-2" name="search" type="search" defaultValue={query.search} placeholder="Title, ID, prompt, checkpoint" /></label>
    <label className="grid gap-1 text-sm">Branch Context<input className="h-9 min-w-0 rounded-md border bg-background px-2" name="branches" defaultValue={query.branches?.join(", ")} placeholder="main, feature/work" /></label>
    <label className="grid gap-1 text-sm">Agent<input className="h-9 min-w-0 rounded-md border bg-background px-2" name="agents" defaultValue={query.agents?.join(", ")} placeholder="Claude" /></label>
    <label className="grid gap-1 text-sm">Model<input className="h-9 min-w-0 rounded-md border bg-background px-2" name="models" defaultValue={query.models?.join(", ")} placeholder="opus" /></label>
    <div className="flex gap-2 sm:col-span-2 lg:col-span-4"><Button type="submit" size="sm">Apply filters</Button><Button type="button" size="sm" variant="outline" onClick={() => onChange({})}>Clear filters</Button></div>
  </form>;
}

function branchContextLabel(session: LogicalSession): string | undefined {
  if (session.branchContexts.length === 0) return undefined;
  return session.branchContexts.map((context) => `${context.ref ?? "detached worktree"}${context.worktreePath ? " (worktree)" : ""}`).join(", ");
}

function SessionList({ sessions, navigate }: { sessions: LogicalSession[] | undefined; navigate: (path: string) => void }) {
  if (sessions === undefined) return <p className="mt-8 text-sm text-muted-foreground">Loading sessions…</p>;
  if (sessions.length === 0) return <p className="mt-8 text-sm text-muted-foreground">No committed sessions found.</p>;
  return <ul className="mt-6 divide-y rounded-lg border">{sessions.map((session) => {
    const branchContext = branchContextLabel(session);
    const open = () => session.sessionId && navigate(`/sessions/${encodeURIComponent(session.sessionId)}`);
    return <li key={session.id}><button type="button" aria-label={`session ${session.title}`} disabled={!session.sessionId} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-accent disabled:opacity-60" onClick={open}><span className={`size-2 shrink-0 rounded-full ${session.status === "live" ? "bg-live live-dot" : "bg-committed"}`} aria-hidden /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{session.title}</span><span className="block truncate text-xs text-muted-foreground">{session.status === "live" ? "Live" : "Committed"}{session.degraded ? " · Degraded" : ""} · {session.agent ?? "Unknown agent"}{session.model ? ` · ${session.model}` : ""} · {session.checkpointCount} checkpoint{session.checkpointCount === 1 ? "" : "s"}</span>{branchContext && <span className="block truncate text-xs text-muted-foreground">Branch context: {branchContext}</span>}</span></button></li>;
  })}</ul>;
}
