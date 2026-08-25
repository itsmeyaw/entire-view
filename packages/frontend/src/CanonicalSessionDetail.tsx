import { useEffect, useRef, useState } from "react";
import type { CanonicalSession, TranscriptItem } from "@entire-view/lib";
import { fetchCanonicalSession } from "@/lib/api";
import { subscribeToSnapshots, type SubscribeToSnapshotsOptions, type SnapshotStreamHandle } from "@/lib/events";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function CanonicalSessionDetail({ sessionId, fetchSession = fetchCanonicalSession, subscribe = subscribeToSnapshots, onBack = () => {} }: {
  sessionId: string;
  fetchSession?: (sessionId: string) => Promise<CanonicalSession | undefined>;
  subscribe?: (options: SubscribeToSnapshotsOptions) => SnapshotStreamHandle;
  onBack?: () => void;
}) {
  const [session, setSession] = useState<CanonicalSession>();
  const [loaded, setLoaded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { let active = true; setLoaded(false); fetchSession(sessionId).then((value) => { if (active) { setSession(value); setLoaded(true); } }).catch(() => { if (active) setLoaded(true); }); return () => { active = false; }; }, [fetchSession, sessionId, refresh]);
  useEffect(() => { const stream = subscribe({ onSnapshot: () => setRefresh((value) => value + 1), onStatus: () => {} }); return () => stream.close(); }, [subscribe]);
  useEffect(() => { if (loaded && !session) backRef.current?.focus(); }, [loaded, session]);
  if (!loaded) return <p className="p-6 text-sm text-muted-foreground">Loading Session…</p>;
  if (!session) return <section className="mx-auto flex max-w-xl flex-col gap-4 p-6"><Button ref={backRef} autoFocus variant="outline" className="self-start" onClick={onBack}>Back to Sessions</Button><Card><CardHeader><CardTitle>Session not found</CardTitle><CardDescription>This committed Session is unavailable or has not landed yet.</CardDescription></CardHeader></Card></section>;
  return <section className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 sm:p-6">
    <header className="flex min-w-0 items-start justify-between gap-3"><div className="min-w-0"><Button variant="ghost" className="mb-2" onClick={onBack}>Back to Sessions</Button><h1 className="break-words text-2xl font-semibold">{session.title}</h1><p className="mt-1 font-mono text-xs text-muted-foreground break-all">{session.sessionId}</p></div><DetailsSheet session={session} /></header>
    {session.warnings.length > 0 && <Alert><AlertTitle>Transcript partially degraded</AlertTitle><AlertDescription>{session.warnings.join(" · ")}</AlertDescription></Alert>}
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]"><Timeline session={session} /><aside className="hidden lg:block"><SessionSummary session={session} /></aside></div>
  </section>;
}

function DetailsSheet({ session }: { session: CanonicalSession }) {
  return <Dialog><DialogTrigger render={<Button variant="outline" className="lg:hidden" aria-label="Open Session details">Details</Button>} /><DialogPortal><DialogBackdrop className="fixed inset-0 bg-black/40" /><DialogContent className="fixed inset-y-0 right-0 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto bg-background p-4 shadow-2xl"><DialogTitle className="sr-only">Session details</DialogTitle><SessionSummary session={session} /><DialogClose render={<Button className="mt-4 w-full">Close details</Button>} /></DialogContent></DialogPortal></Dialog>;
}

function SessionSummary({ session }: { session: CanonicalSession }) {
  const meta = session.transcript.session;
  const duration = meta.createdAt && meta.completedAt ? `${Math.max(0, Date.parse(meta.completedAt) - Date.parse(meta.createdAt)) / 1000}s` : "Unknown";
  return <Card><CardHeader><CardTitle>Session details</CardTitle><CardDescription>{session.checkpointCount} Checkpoints</CardDescription></CardHeader><CardContent className="flex flex-col gap-3 text-sm"><Metadata label="Agents" value={session.agents.join(", ") || "Unknown"} /><Metadata label="Models" value={session.models.join(", ") || "Unknown"} /><Metadata label="Contributor" value={meta.contributor ?? "Unknown"} /><Metadata label="Started" value={meta.createdAt ?? "Unknown"} /><Metadata label="Duration" value={duration} /><Metadata label="Files" value={meta.filesTouched?.join(", ") ?? "Unknown"} />{meta.attribution?.totalLines !== undefined && <Metadata label="Lines" value={String(meta.attribution.totalLines)} />}{meta.tokenUsage && <Metadata label="Tokens" value={`${meta.tokenUsage.inputTokens + meta.tokenUsage.outputTokens} known`} />}</CardContent></Card>;
}
function Metadata({ label, value }: { label: string; value: string }) { return <div className="flex flex-col gap-0.5"><span className="text-xs text-muted-foreground">{label}</span><span className="break-words">{value}</span></div>; }

function Timeline({ session }: { session: CanonicalSession }) {
  return <ol aria-label="Session transcript" className="flex min-w-0 flex-col gap-3">{session.transcript.items.map((item, index) => <li key={index} className="min-w-0"><TranscriptEntry item={item} />{session.markers.filter((marker) => marker.afterItem === index + 1).map((marker) => <div key={`${marker.kind}-${marker.checkpointId}`} className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">{marker.kind === "checkpoint" ? "Checkpoint" : "Landing commit"}</Badge><span>{marker.label}</span>{!marker.positioned && <span>(position unavailable)</span>}</div>)}</li>)}</ol>;
}
function TranscriptEntry({ item }: { item: TranscriptItem }) {
  if (item.kind === "user" || item.kind === "assistant") return <article data-speaker={item.kind} className={item.kind === "user" ? "rounded-lg border bg-muted/40 p-4" : "border-l-2 border-primary/50 py-2 pl-4"}><p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{item.kind === "user" ? "Prompt" : "Response"}</p><p className="whitespace-pre-wrap break-words text-sm leading-6">{item.text}</p></article>;
  if (item.kind === "tool-call") return <article className="rounded-md border p-3"><Badge variant="secondary">Tool call</Badge><p className="mt-2 break-words font-mono text-xs">{item.name}</p></article>;
  return <Alert><AlertTitle>Unreadable transcript content</AlertTitle><AlertDescription className="break-all">{item.raw}</AlertDescription></Alert>;
}
