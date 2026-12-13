"use client";

import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, Download, FileText, History, Pencil, Plus, Search, Sparkles, X } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, requestId, useNow, type Decision, type DecisionStatus, type MemoryView, type RoomRef } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { HexAvatar } from "./bits";

type Filter = "active" | "all" | "superseded" | "retracted";
const STATUS_TONE: Record<DecisionStatus, "honey" | "muted" | "danger"> = { active: "honey", superseded: "muted", retracted: "danger" };

export function MemoryTab({ room, view, reload }: { room: RoomRef; view: MemoryView | undefined; reload: () => Promise<void> }) {
  const now = useNow();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("active");
  const [tag, setTag] = useState<string | null>(null);
  const [editing, setEditing] = useState<Decision | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const decisions = useMemo(() => view?.memory?.decisions ?? [], [view]);
  const tags = useMemo(() => [...new Set(decisions.flatMap((d) => d.affects))].sort(), [decisions]);
  const shown = decisions.filter(
    (d) =>
      (filter === "all" || d.status === filter) &&
      (!tag || d.affects.includes(tag)) &&
      (!query || `${d.id} ${d.title} ${d.summary} ${d.rationale ?? ""}`.toLowerCase().includes(query.toLowerCase())),
  );

  if (!view) return <MemorySkeleton />;
  if (!view.memory) {
    return (
      <Empty
        icon={<Sparkles />}
        title={view.connection === "online" ? "Syncing shared memory..." : "No shared memory on this computer yet"}
        body={view.connection === "online" ? "This takes a moment the first time." : "It will appear as soon as this computer reaches the host."}
      />
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted">
          Memory revision <span className="font-mono text-ink-2">{view.memory.revision}</span> · synced {relativeTime(view.syncedAt, now)}
          {room.roots[0] && (
            <>
              {" "}· file <code className="font-mono text-[12px] text-ink-2">.hivelink/memory.hive</code>
            </>
          )}
        </p>
        <div className="flex gap-2">
          <a href={`/api/rooms/${room.id}/snapshot`} download className="inline-flex h-8 items-center gap-2 rounded-xl border border-line-2 bg-panel-2/60 px-3 text-[13px] font-medium text-ink transition-colors hover:border-honey/50">
            <Download className="size-4" /> Export snapshot
          </a>
          <Button size="sm" variant="honey" onClick={() => setEditing("new")} disabled={room.connection !== "online"}>
            <Plus /> New decision
          </Button>
        </div>
      </div>

      <BriefCard room={room} view={view} reload={reload} now={now} />

      <Card>
        <CardHeader icon={<Sparkles />} title="Decisions" subtitle="Agents build on these instead of re-deciding. Every change is a new version; nothing is overwritten." />
        <CardBody className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <Input aria-label="Search decisions" placeholder="Search decisions..." value={query} onChange={(e) => setQuery(e.target.value)} className="pl-9" />
            </div>
            <div role="tablist" aria-label="Status" className="flex rounded-xl border border-line-2 bg-bg/50 p-1">
              {(["active", "all", "superseded", "retracted"] as Filter[]).map((f) => (
                <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn("relative rounded-lg px-3 py-1.5 text-[12.5px] font-medium capitalize transition-colors", filter === f ? "text-[#1a1203]" : "text-muted hover:text-ink")}>
                  {filter === f && <motion.span layoutId="mem-filter" className="absolute inset-0 rounded-lg bg-honey" transition={{ type: "spring", stiffness: 400, damping: 32 }} />}
                  <span className="relative">{f}</span>
                </button>
              ))}
            </div>
          </div>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <button key={t} onClick={() => setTag(tag === t ? null : t)} aria-pressed={tag === t} className={cn("rounded-full border px-2.5 py-0.5 text-[12px] transition-colors", tag === t ? "border-honey/60 bg-honey/15 text-honey-2" : "border-line-2 text-muted hover:text-ink")}>
                  #{t}
                </button>
              ))}
            </div>
          )}

          {shown.length === 0 ? (
            <Empty icon={<Sparkles />} title={decisions.length === 0 ? "No decisions yet" : "Nothing matches"} body={decisions.length === 0 ? "When an agent calls publish_decision, or you add one here, it appears instantly on every teammate's dashboard." : "Try another filter."} />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              <AnimatePresence initial={false}>
                {shown.map((d) => (
                  <DecisionCard key={d.id} d={d} now={now} room={room} expanded={open === d.id} onToggle={() => setOpen(open === d.id ? null : d.id)} onEdit={() => setEditing(d)} />
                ))}
              </AnimatePresence>
            </div>
          )}
        </CardBody>
      </Card>

      <AnimatePresence>{editing && <DecisionEditor room={room} decision={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}</AnimatePresence>
    </div>
  );
}

function BriefCard({ room, view, reload, now }: { room: RoomRef; view: MemoryView; reload: () => Promise<void>; now: number }) {
  const brief = view.memory?.brief ?? null;
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState("");
  const [base, setBase] = useState(0);
  const [err, setErr] = useState<{ msg: string; stale?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const start = () => {
    setText(brief?.text ?? "");
    setBase(brief?.version ?? 0);
    setErr(null);
    setEdit(true);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/rooms/${room.id}/brief`, { method: "PUT", body: { requestId: requestId(), baseVersion: base, text } });
      setEdit(false);
      await reload();
    } catch (x) {
      if (x instanceof ApiError && x.code === "STALE_REVISION") setErr({ msg: `A teammate changed the brief while you were editing (now v${x.currentVersion ?? "?"}). Your text is kept below: reload their version, merge, and save again.`, stale: true });
      else setErr({ msg: x instanceof ApiError ? x.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="overflow-hidden">
      <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-honey-2 via-honey to-honey-deep" />
      <CardHeader
        icon={<FileText />}
        title="Project brief"
        subtitle={brief ? `v${brief.version} · ${brief.updatedBy.displayName} · ${relativeTime(brief.updatedAt, now)}` : "What you are building, for whom, and the key constraints."}
        action={!edit && <Button size="sm" onClick={start} disabled={room.connection !== "online"}><Pencil /> {brief ? "Edit" : "Write brief"}</Button>}
      />
      <CardBody>
        {edit ? (
          <form onSubmit={(e) => void save(e)} className="grid gap-3">
            {err && (
              <div className={cn("flex gap-2 rounded-lg border px-3 py-2 text-[12.5px]", err.stale ? "border-honey/40 bg-honey/10 text-honey-2" : "border-danger/30 bg-danger/10 text-danger")}>
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {err.msg}
              </div>
            )}
            <Label htmlFor="brief">Brief (editing v{base || "new"})</Label>
            <Textarea id="brief" value={text} onChange={(e) => setText(e.target.value)} maxLength={8000} rows={7} required />
            <div className="flex justify-end gap-2">
              {err?.stale && (
                <Button
                  onClick={() => {
                    void reload().then(() => {
                      setBase(view.memory?.brief?.version ?? base);
                      setErr(null);
                    });
                  }}
                >
                  Use latest version as base
                </Button>
              )}
              <Button variant="ghost" onClick={() => setEdit(false)}>Cancel</Button>
              <Button type="submit" variant="honey" disabled={busy || !text.trim()}>{busy ? "Saving..." : "Save brief"}</Button>
            </div>
          </form>
        ) : brief ? (
          <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-ink-2">{brief.text}</p>
        ) : (
          <p className="text-[14px] text-faint">No brief yet. Ask your agent to call update_project_brief, or write one here.</p>
        )}
      </CardBody>
    </Card>
  );
}

function DecisionCard({ d, now, room, expanded, onToggle, onEdit }: { d: Decision; now: number; room: RoomRef; expanded: boolean; onToggle: () => void; onEdit: () => void }) {
  const [history, setHistory] = useState<Decision[] | null>(null);
  const toggle = () => {
    onToggle();
    if (!expanded && !history) void api<{ versions: Decision[] }>(`/api/rooms/${room.id}/decisions/${d.id}`).then((h) => setHistory(h.versions)).catch(() => setHistory([]));
  };
  return (
    <motion.article layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} className={cn("group relative rounded-xl border bg-bg/40 p-4 transition-colors", d.status === "active" ? "border-line hover:border-honey/40" : "border-line opacity-70")}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="rounded-md border border-honey/40 bg-honey/10 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-honey-2">{d.id}</span>
          <span className="font-mono text-[11px] text-faint">v{d.version}</span>
          {d.status !== "active" && <Badge tone={STATUS_TONE[d.status]}>{d.status}</Badge>}
        </div>
        <div className="flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Button size="icon" variant="ghost" aria-label={`Edit ${d.id}`} onClick={onEdit} disabled={room.connection !== "online"}><Pencil /></Button>
          <Button size="icon" variant="ghost" aria-label={`History of ${d.id}`} aria-expanded={expanded} onClick={toggle}><History /></Button>
        </div>
      </div>
      <h3 className="mt-2.5 text-[15.5px] font-semibold leading-snug tracking-[-0.01em] text-ink">{d.title}</h3>
      <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-2">{d.summary}</p>
      {d.rationale && <p className="mt-2 border-l-2 border-violet/40 pl-3 text-[13px] italic leading-relaxed text-muted">{d.rationale}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">{d.affects.map((a) => <span key={a} className="rounded-full bg-raise px-2 py-0.5 text-[11px] text-muted">#{a}</span>)}</div>
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-faint">
          <HexAvatar name={d.author.displayName} seed={d.author.memberId} size={18} /> {d.author.displayName} · {relativeTime(d.updatedAt, now)}
        </span>
      </div>
      <AnimatePresence>
        {expanded && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mt-4 border-t border-line pt-3">
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">History</p>
              {!history ? (
                <Skeleton className="h-12" />
              ) : (
                <ol className="grid gap-2">
                  {[...history].reverse().map((v) => (
                    <li key={v.version} className="flex gap-3 text-[12.5px]">
                      <span className="font-mono text-honey">v{v.version}</span>
                      <span className="min-w-0 flex-1 text-ink-2">
                        {v.summary} <span className="text-faint">· {v.author.displayName}, {relativeTime(v.updatedAt, now)}{v.status !== "active" ? ` · ${v.status}` : ""}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
}

function DecisionEditor({ room, decision, onClose, onSaved }: { room: RoomRef; decision: Decision | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [title, setTitle] = useState(decision?.title ?? "");
  const [summary, setSummary] = useState(decision?.summary ?? "");
  const [rationale, setRationale] = useState(decision?.rationale ?? "");
  const [affects, setAffects] = useState((decision?.affects ?? []).join(", "));
  const [status, setStatus] = useState<DecisionStatus>(decision?.status ?? "active");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const tags = affects.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);
    try {
      await api(`/api/rooms/${room.id}/decisions`, {
        method: "POST",
        body: { requestId: requestId(), title, summary, ...(rationale.trim() ? { rationale } : {}), affects: tags, status, ...(decision ? { id: decision.id, baseVersion: decision.version } : {}) },
      });
      await onSaved();
      onClose();
    } catch (x) {
      setErr(x instanceof ApiError && x.code === "STALE_REVISION" ? `Someone updated ${decision?.id ?? "this"} meanwhile (now v${x.currentVersion ?? "?"}). Close, review their version, and edit again.` : x instanceof ApiError ? x.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <motion.form
        role="dialog"
        aria-modal
        aria-label={decision ? `Edit ${decision.id}` : "New decision"}
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.98 }}
        transition={{ type: "spring", stiffness: 320, damping: 28 }}
        onSubmit={(e) => void save(e)}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        className="hl-panel w-full max-w-[560px] rounded-2xl p-6"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[18px] font-semibold tracking-[-0.02em]">{decision ? `Edit ${decision.id} (from v${decision.version})` : "New decision"}</h2>
          <Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}><X /></Button>
        </div>
        <div className="mt-5 grid gap-4">
          {err && <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{err}</p>}
          <div><Label htmlFor="d-title">Title</Label><Input id="d-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required placeholder="IDs are strings" /></div>
          <div><Label htmlFor="d-sum">What was decided</Label><Textarea id="d-sum" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={4000} required rows={3} placeholder="userId is a string in every API and table." /></div>
          <div><Label htmlFor="d-why">Why (optional)</Label><Textarea id="d-why" value={rationale} onChange={(e) => setRationale(e.target.value)} maxLength={4000} rows={2} /></div>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <div><Label htmlFor="d-aff">Affects (comma separated)</Label><Input id="d-aff" value={affects} onChange={(e) => setAffects(e.target.value)} placeholder="api, frontend, db" /></div>
            {decision && (
              <div>
                <Label htmlFor="d-status">Status</Label>
                <select id="d-status" value={status} onChange={(e) => setStatus(e.target.value as DecisionStatus)} className="h-10 rounded-xl border border-line-2 bg-bg/60 px-3 text-[14px] text-ink outline-none focus:border-honey/70">
                  <option value="active">active</option>
                  <option value="superseded">superseded</option>
                  <option value="retracted">retracted</option>
                </select>
              </div>
            )}
          </div>
          <p className="text-[12px] text-faint">This is shared with everyone in the room. Do not include secrets or private details.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="honey" disabled={busy || !title.trim() || !summary.trim()}>{busy ? "Saving..." : decision ? `Save as v${decision.version + 1}` : "Record decision"}</Button>
          </div>
        </div>
      </motion.form>
    </motion.div>
  );
}

export function Empty({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="grid place-items-center gap-3 rounded-xl border border-dashed border-line-2 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center text-honey [&_svg]:size-5" style={{ clipPath: "polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0% 50%)", background: "color-mix(in oklab, var(--color-honey) 14%, transparent)" }}>{icon}</span>
      <p className="text-[15px] font-medium text-ink">{title}</p>
      <p className="max-w-[44ch] text-[13px] leading-relaxed text-muted">{body}</p>
    </div>
  );
}

function MemorySkeleton() {
  return (
    <div className="grid gap-5" aria-busy>
      <Skeleton className="h-8 w-80" />
      <Skeleton className="h-40 rounded-2xl" />
      <div className="grid gap-3 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}</div>
    </div>
  );
}
