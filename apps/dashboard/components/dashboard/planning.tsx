"use client";

import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, ArrowRight, Check, CircleDot, Clock, FileCode2, GitBranch, Hourglass, Lightbulb, Link2, Lock, MessageSquare, Plus, ShieldCheck, X } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, requestId, useNow, type Contract, type Planning, type Proposal, type Review, type RoomRef, type Task, type Verdict } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { HexAvatar } from "./bits";
import { Empty } from "./memory";

export interface PlanProps {
  room: RoomRef;
  plan: Planning | undefined;
  reload: () => Promise<void>;
  isLeader: boolean;
  error?: ApiError | undefined;
}

/** Loading placeholder, or the reason loading failed (never an endless skeleton). */
function PlanLoading({ error }: { error?: ApiError | undefined }) {
  if (!error) return <PlanSkeleton />;
  const old = error.status === 404;
  return (
    <Empty
      icon={<AlertTriangle />}
      title={old ? "The HiveLink background service on this computer is out of date" : "Couldn't load the plan"}
      body={old ? "It was started before this update. Restart it: hivelink daemon stop, then hivelink daemon start, then run hivelink dashboard again." : error.message}
    />
  );
}

// ---- shared ------------------------------------------------------------------

/** Sends one planning operation as the signed-in person (never as an agent). */
function usePlanOp(room: RoomRef, reload: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; msg: string } | null>(null);
  const run = async (key: string, op: Record<string, unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await api(`/api/rooms/${room.id}/planning/ops`, { method: "POST", body: { requestId: requestId(), op } });
      await reload();
      return true;
    } catch (x) {
      const msg = x instanceof ApiError ? (x.code === "STALE_REVISION" ? `Someone changed this meanwhile (now v${x.currentVersion ?? "?"}). It has been reloaded; try again.` : x.message) : "Could not save";
      setError({ key, msg });
      if (x instanceof ApiError && x.code === "STALE_REVISION") void reload();
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { run, busy, error, offline: room.connection !== "online" };
}

function until(iso: string, now: number) {
  const m = Math.round((Date.parse(iso) - now) / 60_000);
  if (m <= 0) return "expired";
  if (m < 60) return `${m}m left`;
  return `${Math.round(m / 60)}h left`;
}

const VERDICT: Record<Verdict, { label: string; tone: "honey" | "danger" | "violet" | "muted" }> = {
  support: { label: "supports", tone: "honey" },
  object: { label: "objects", tone: "danger" },
  question: { label: "asks", tone: "violet" },
  alternative: { label: "suggests", tone: "muted" },
};

function IdChip({ id, tone = "honey" }: { id: string; tone?: "honey" | "violet" | "muted" }) {
  const c = tone === "honey" ? "border-honey/40 bg-honey/10 text-honey-2" : tone === "violet" ? "border-violet/40 bg-violet/10 text-violet" : "border-line-2 bg-raise text-ink-2";
  return <span className={cn("rounded-md border px-1.5 py-0.5 font-mono text-[11.5px] font-semibold", c)}>{id}</span>;
}

function ErrorLine({ msg }: { msg: string }) {
  return (
    <p role="alert" className="flex gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {msg}
    </p>
  );
}

function Reviews({ reviews, now }: { reviews: Review[]; now: number }) {
  if (!reviews.length) return <p className="text-[12.5px] text-faint">No reviews yet.</p>;
  return (
    <ol className="grid gap-2.5">
      {reviews.map((r, i) => (
        <li key={i} className="flex gap-2.5">
          <HexAvatar name={r.author.displayName} seed={r.author.memberId} size={22} />
          <div className="min-w-0 flex-1 text-[13px]">
            <p className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-ink">{r.author.displayName}</span>
              <Badge tone={VERDICT[r.verdict].tone}>{VERDICT[r.verdict].label}</Badge>
              <span className="text-[11px] text-faint">{r.author.sessionId === "human" ? "in person" : "via agent"} · {relativeTime(r.at, now)}</span>
            </p>
            <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-ink-2">{r.comment}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Leader-only approve/reject with a written rationale. */
function DecideBox({ label, onDecide, busy, blocked }: { label: string; onDecide: (outcome: "approved" | "rejected", rationale: string) => void; busy: boolean; blocked?: string }) {
  const [why, setWhy] = useState("");
  return (
    <div className="grid gap-2 rounded-xl border border-honey/30 bg-honey/[0.06] p-3">
      <p className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.08em] text-honey-2"><ShieldCheck className="size-3.5" /> Leader decision: {label}</p>
      {blocked && <p className="flex gap-2 text-[12.5px] text-honey-2"><Lock className="mt-0.5 size-3.5 shrink-0" />{blocked}</p>}
      <Textarea aria-label="Rationale" value={why} onChange={(e) => setWhy(e.target.value)} rows={2} maxLength={4000} placeholder="Why (recorded with the decision)" className="min-h-0" />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="danger" disabled={busy || !why.trim()} onClick={() => onDecide("rejected", why)}><X /> Reject</Button>
        <Button size="sm" variant="honey" disabled={busy || !why.trim() || Boolean(blocked)} onClick={() => onDecide("approved", why)}><Check /> Approve</Button>
      </div>
    </div>
  );
}

function ReviewBox({ onReview, busy }: { onReview: (verdict: Verdict, comment: string) => void; busy: boolean }) {
  const [verdict, setVerdict] = useState<Verdict>("support");
  const [comment, setComment] = useState("");
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onReview(verdict, comment);
        setComment("");
      }}
    >
      <div className="flex flex-wrap gap-1">
        {(Object.keys(VERDICT) as Verdict[]).map((v) => (
          <button key={v} type="button" aria-pressed={verdict === v} onClick={() => setVerdict(v)} className={cn("rounded-full border px-2.5 py-0.5 text-[12px] capitalize transition-colors", verdict === v ? "border-honey/60 bg-honey/15 text-honey-2" : "border-line-2 text-muted hover:text-ink")}>
            {v}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <Input aria-label="Review comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={4000} placeholder="Your review" className="h-9" />
        <Button type="submit" size="sm" disabled={busy || !comment.trim()}><MessageSquare /> Review</Button>
      </div>
    </form>
  );
}

function PlanSkeleton() {
  return (
    <div className="grid gap-4" aria-busy>
      <Skeleton className="h-8 w-72" />
      <div className="grid gap-3 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40 rounded-xl" />)}</div>
    </div>
  );
}

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

// ---- Planning (proposals) --------------------------------------------------------

const PROPOSAL_TONE: Record<Proposal["status"], "honey" | "violet" | "danger" | "muted" | "ghost"> = { open: "violet", escalated: "honey", approved: "honey", rejected: "danger", withdrawn: "ghost" };

export function PlanningTab({ room, plan, reload, isLeader, error }: PlanProps) {
  const now = useNow();
  const op = usePlanOp(room, reload);
  const [creating, setCreating] = useState(false);
  if (!plan) return <PlanLoading error={error} />;
  const pending = plan.proposals.filter((p) => p.status === "open" || p.status === "escalated").sort((a, b) => (a.status === "escalated" ? -1 : 0) - (b.status === "escalated" ? -1 : 0));
  const decided = plan.proposals.filter((p) => !pending.includes(p)).reverse();
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted">
          <span className="text-ink-2">{pending.length}</span> open · <span className="text-ink-2">{decided.length}</span> decided · deliberation is capped at 3 rounds, then it goes to the leader
        </p>
        <Button size="sm" variant="honey" onClick={() => setCreating(true)} disabled={op.offline}><Plus /> New proposal</Button>
      </div>
      <AnimatePresence>{creating && <ProposalForm onClose={() => setCreating(false)} op={op} />}</AnimatePresence>
      {plan.proposals.length === 0 ? (
        <Empty icon={<Lightbulb />} title="No proposals yet" body="When an agent calls propose_architecture, or you add one here, the team can review it and the leader decides." />
      ) : (
        <>
          {pending.length > 0 && (
            <section className="grid gap-3 lg:grid-cols-2">
              {pending.map((p) => <ProposalCard key={p.id} p={p} now={now} op={op} isLeader={isLeader} />)}
            </section>
          )}
          {decided.length > 0 && (
            <section>
              <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.12em] text-faint">Decided</p>
              <div className="grid gap-3 lg:grid-cols-2">{decided.map((p) => <ProposalCard key={p.id} p={p} now={now} op={op} isLeader={isLeader} />)}</div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function ProposalCard({ p, now, op, isLeader }: { p: Proposal; now: number; op: ReturnType<typeof usePlanOp>; isLeader: boolean }) {
  const open = p.status === "open" || p.status === "escalated";
  const objections = p.reviews.filter((r) => r.verdict === "object").length;
  return (
    <motion.article layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={cn("relative grid gap-3 rounded-xl border bg-bg/40 p-4", p.status === "escalated" ? "border-honey/50 hl-glow-ring" : open ? "border-line hover:border-honey/30" : "border-line opacity-80")}>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={p.id} />
        <Badge tone={PROPOSAL_TONE[p.status]}>{p.status === "escalated" ? "needs the leader" : p.status}</Badge>
        {open && <span className="font-mono text-[11px] text-faint">round {p.round}/3</span>}
        {objections > 0 && open && <Badge tone="danger">{objections} objection{objections > 1 ? "s" : ""}</Badge>}
        <span className="ml-auto inline-flex items-center gap-1.5 text-[11.5px] text-faint"><HexAvatar name={p.author.displayName} seed={p.author.memberId} size={18} />{p.author.displayName} · {relativeTime(p.updatedAt, now)}</span>
      </div>
      <h3 className="text-[15.5px] font-semibold leading-snug tracking-[-0.01em]">{p.title}</h3>
      <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-2">{p.body}</p>
      {p.alternatives.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">Alternatives considered</p>
          <ul className="grid gap-1">{p.alternatives.map((a) => <li key={a} className="flex gap-2 text-[13px] text-muted"><GitBranch className="mt-0.5 size-3.5 shrink-0 text-violet" />{a}</li>)}</ul>
        </div>
      )}
      {p.affects.length > 0 && <div className="flex flex-wrap gap-1">{p.affects.map((a) => <span key={a} className="rounded-full bg-raise px-2 py-0.5 text-[11px] text-muted">#{a}</span>)}</div>}
      <div className="border-t border-line pt-3"><Reviews reviews={p.reviews} now={now} /></div>
      {p.decision && (
        <p className={cn("border-l-2 pl-3 text-[13px] leading-relaxed", p.decision.outcome === "approved" ? "border-honey text-ink-2" : "border-danger text-ink-2")}>
          <span className="font-medium">{p.decision.outcome === "approved" ? "Approved" : "Rejected"} by {p.decision.by.displayName}</span> · {relativeTime(p.decision.at, now)}
          <br />
          <span className="italic text-muted">{p.decision.rationale}</span>
        </p>
      )}
      {open && !op.offline && <ReviewBox busy={op.busy === `r-${p.id}`} onReview={(verdict, comment) => void op.run(`r-${p.id}`, { op: "proposal.review", proposalId: p.id, verdict, comment })} />}
      {open && isLeader && !op.offline && <DecideBox label={p.id} busy={op.busy === `d-${p.id}`} onDecide={(outcome, rationale) => void op.run(`d-${p.id}`, { op: "proposal.decide", proposalId: p.id, outcome, rationale })} />}
      {op.error && op.error.key.endsWith(p.id) && <ErrorLine msg={op.error.msg} />}
    </motion.article>
  );
}

function ProposalForm({ onClose, op }: { onClose: () => void; op: ReturnType<typeof usePlanOp> }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [alts, setAlts] = useState("");
  const [affects, setAffects] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await op.run("new-proposal", { op: "proposal.create", title, body, ...(alts.trim() ? { alternatives: alts.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 8) } : {}), ...(affects.trim() ? { affects: list(affects).slice(0, 12) } : {}) });
    if (ok) onClose();
  };
  return (
    <motion.form initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} onSubmit={(e) => void submit(e)} className="overflow-hidden">
      <Card className="grid gap-4 p-5">
        <div className="flex items-center justify-between"><h2 className="text-[16px] font-semibold">New proposal</h2><Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}><X /></Button></div>
        {op.error?.key === "new-proposal" && <ErrorLine msg={op.error.msg} />}
        <div><Label htmlFor="p-title">Title</Label><Input id="p-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required placeholder="REST API with JSON, versioned under /api/v1" /></div>
        <div><Label htmlFor="p-body">Proposal</Label><Textarea id="p-body" value={body} onChange={(e) => setBody(e.target.value)} maxLength={8000} required rows={4} placeholder="What, why, trade-offs" /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="p-alt">Alternatives (one per line)</Label><Textarea id="p-alt" value={alts} onChange={(e) => setAlts(e.target.value)} rows={2} className="min-h-0" /></div>
          <div><Label htmlFor="p-aff">Affects (comma separated)</Label><Input id="p-aff" value={affects} onChange={(e) => setAffects(e.target.value)} placeholder="api, web" /></div>
        </div>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="honey" disabled={op.busy === "new-proposal" || !title.trim() || !body.trim()}>Propose</Button></div>
      </Card>
    </motion.form>
  );
}

// ---- Tasks -------------------------------------------------------------------------

const COLUMNS: { id: string; label: string; icon: ReactNode; match: (t: Task) => boolean }[] = [
  { id: "waiting", label: "Waiting", icon: <Hourglass />, match: (t) => t.status === "proposed" },
  { id: "ready", label: "Ready", icon: <CircleDot />, match: (t) => t.status === "ready" },
  { id: "active", label: "In progress", icon: <Clock />, match: (t) => t.status === "claimed" || t.status === "in_progress" || t.status === "blocked" },
  { id: "review", label: "Submitted", icon: <ShieldCheck />, match: (t) => t.status === "submitted" || t.status === "validated" },
  { id: "done", label: "Done", icon: <Check />, match: (t) => t.status === "completed" || t.status === "cancelled" },
];

export function TasksTab({ room, plan, reload, isLeader, error }: PlanProps) {
  const now = useNow();
  const op = usePlanOp(room, reload);
  const [creating, setCreating] = useState(false);
  if (!plan) return <PlanLoading error={error} />;
  const statusOf = new Map(plan.tasks.map((t) => [t.id, t.status]));
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted">A task is ready only when its dependencies are done and the contracts it builds on are approved and acknowledged. Claims are leases: if an agent goes quiet, the task frees itself.</p>
        <Button size="sm" variant="honey" onClick={() => setCreating(true)} disabled={op.offline}><Plus /> New task</Button>
      </div>
      <AnimatePresence>{creating && <TaskForm onClose={() => setCreating(false)} op={op} plan={plan} />}</AnimatePresence>
      {plan.reservations.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-faint">Reserved</span>
          {plan.reservations.map((r) => (
            <span key={`${r.resource}-${r.by.memberId}`} className="inline-flex items-center gap-1.5 rounded-full border border-line-2 bg-raise/70 px-2.5 py-1 text-[12px]">
              <Lock className="size-3 text-honey" /> <code className="font-mono text-ink-2">{r.resource}</code> <span className="text-faint">{r.by.displayName}{r.taskId ? ` · ${r.taskId}` : ""} · {until(r.expiresAt, now)}</span>
            </span>
          ))}
        </div>
      )}
      {plan.tasks.length === 0 ? (
        <Empty icon={<CircleDot />} title="No tasks yet" body="Agents add them with create_task, or you can add one here. Tasks list the contracts they build on, so nobody codes against an unagreed interface." />
      ) : (
        <div className="hl-scroll -mx-4 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
          <div className="grid min-w-[1080px] grid-cols-5 gap-3">
            {COLUMNS.map((c) => {
              const tasks = plan.tasks.filter(c.match);
              return (
                <section key={c.id} aria-label={c.label} className="flex flex-col gap-2.5 rounded-2xl border border-line bg-panel/40 p-2.5">
                  <header className="flex items-center gap-2 px-1.5 pt-1 text-[12.5px] font-medium text-muted [&_svg]:size-3.5">
                    <span className={cn(c.id === "ready" ? "text-honey" : "text-faint")}>{c.icon}</span>
                    {c.label}
                    <span className="ml-auto rounded-full bg-raise px-1.5 font-mono text-[11px] text-ink-2">{tasks.length}</span>
                  </header>
                  {tasks.map((t) => <TaskCard key={t.id} t={t} plan={plan} statusOf={statusOf} now={now} op={op} isLeader={isLeader} />)}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function TaskCard({ t, plan, statusOf, now, op, isLeader }: { t: Task; plan: Planning; statusOf: Map<string, Task["status"]>; now: number; op: ReturnType<typeof usePlanOp>; isLeader: boolean }) {
  const r = plan.readiness[t.id];
  const last = t.notes.at(-1);
  const [note, setNote] = useState("");
  const [acting, setActing] = useState(false);
  const done = t.status === "completed" || t.status === "cancelled";
  return (
    <motion.article layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={cn("grid gap-2 rounded-xl border bg-bg/60 p-3", t.status === "ready" ? "border-honey/40" : t.status === "blocked" ? "border-danger/40" : "border-line", done && "opacity-70")}>
      <div className="flex items-center gap-1.5">
        <IdChip id={t.id} tone={t.status === "ready" ? "honey" : "muted"} />
        {t.component && <span className="rounded-full bg-raise px-2 py-0.5 text-[11px] text-muted">{t.component}</span>}
        {t.status === "blocked" && <Badge tone="danger" className="ml-auto">blocked</Badge>}
        {t.status === "cancelled" && <Badge tone="ghost" className="ml-auto">cancelled</Badge>}
      </div>
      <h3 className="text-[13.5px] font-semibold leading-snug">{t.title}</h3>
      {t.claim && (
        <p className="flex items-center gap-1.5 text-[12px] text-ink-2">
          <HexAvatar name={t.claim.by.displayName} seed={t.claim.by.memberId} size={18} /> {t.claim.by.displayName}
          <span className="ml-auto font-mono text-[11px] text-faint">{until(t.claim.leaseExpiresAt, now)}</span>
        </p>
      )}
      {(t.dependsOn.length > 0 || t.requiredContracts.length > 0) && (
        <div className="flex flex-wrap gap-1">
          {t.dependsOn.map((d) => {
            const s = statusOf.get(d);
            return <span key={d} className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-px font-mono text-[10.5px]", s === "completed" || s === "validated" ? "border-honey/30 text-honey-2" : "border-line-2 text-faint")}><Link2 className="size-2.5" />{d}</span>;
          })}
          {t.requiredContracts.map((c) => <span key={c} className="inline-flex items-center gap-1 rounded-md border border-violet/30 px-1.5 py-px font-mono text-[10.5px] text-violet"><FileCode2 className="size-2.5" />{c}</span>)}
        </div>
      )}
      {r && !r.ready && t.status === "proposed" && (
        <ul className="grid gap-1 rounded-lg bg-raise/50 p-2">
          {r.missing.map((m) => <li key={m} className="flex gap-1.5 text-[11.5px] leading-snug text-muted"><span className="mt-1.5 size-1.5 shrink-0 rotate-45 rounded-[1px] bg-honey/70" />{m}</li>)}
        </ul>
      )}
      {t.evidence.length > 0 && (t.status === "submitted" || t.status === "completed") && (
        <ul className="grid gap-0.5 rounded-lg border border-line p-2">
          {t.evidence.map((e) => <li key={e} className="flex gap-1.5 text-[11.5px] text-ink-2"><Check className="mt-0.5 size-3 shrink-0 text-honey" />{e}</li>)}
        </ul>
      )}
      {last && <p className="line-clamp-2 text-[11.5px] text-faint"><span className="text-muted">{last.by.displayName} ({last.kind}):</span> {last.text}</p>}
      {isLeader && !done && !op.offline && (t.status === "submitted" || acting) && (
        <div className="grid gap-1.5 border-t border-line pt-2">
          <Input aria-label={`Note for ${t.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder={t.status === "submitted" ? "Review note" : "Why cancel?"} className="h-8 text-[12.5px]" />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" disabled={!note.trim() || op.busy !== null} onClick={() => void op.run(`c-${t.id}`, { op: "task.cancel", taskId: t.id, note })}>Cancel task</Button>
            {t.status === "submitted" && <Button size="sm" variant="honey" className="h-7 px-2 text-[12px]" disabled={!note.trim() || op.busy !== null} onClick={() => void op.run(`c-${t.id}`, { op: "task.complete", taskId: t.id, note })}><Check /> Complete</Button>}
          </div>
        </div>
      )}
      {isLeader && !done && !op.offline && t.status !== "submitted" && !acting && (
        <button onClick={() => setActing(true)} className="justify-self-end text-[11.5px] text-faint transition-colors hover:text-danger">Cancel...</button>
      )}
      {op.error?.key === `c-${t.id}` && <ErrorLine msg={op.error.msg} />}
    </motion.article>
  );
}

function TaskForm({ onClose, op, plan }: { onClose: () => void; op: ReturnType<typeof usePlanOp>; plan: Planning }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [component, setComponent] = useState("");
  const [deps, setDeps] = useState("");
  const [contracts, setContracts] = useState("");
  const [planningOnly, setPlanningOnly] = useState(false);
  const refs = plan.contracts.flatMap((c) => c.versions.filter((v) => v.status === "approved" || v.status === "review").map((v) => `${c.id}@${v.version}`));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await op.run("new-task", {
      op: "task.create",
      title,
      ...(description.trim() ? { description } : {}),
      ...(component.trim() ? { component: component.trim() } : {}),
      dependsOn: list(deps).map((d) => d.toUpperCase()),
      requiredContracts: list(contracts).map((d) => d.toUpperCase()),
      planningOnly,
    });
    if (ok) onClose();
  };
  return (
    <motion.form initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} onSubmit={(e) => void submit(e)} className="overflow-hidden">
      <Card className="grid gap-4 p-5">
        <div className="flex items-center justify-between"><h2 className="text-[16px] font-semibold">New task</h2><Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}><X /></Button></div>
        {op.error?.key === "new-task" && <ErrorLine msg={op.error.msg} />}
        <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
          <div><Label htmlFor="t-title">Title</Label><Input id="t-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required placeholder="Users API: GET /api/users/:id" /></div>
          <div><Label htmlFor="t-comp">Component</Label><Input id="t-comp" value={component} onChange={(e) => setComponent(e.target.value)} maxLength={60} placeholder="api" /></div>
        </div>
        <div><Label htmlFor="t-desc">Description</Label><Textarea id="t-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} rows={2} className="min-h-0" /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label htmlFor="t-deps">Depends on (comma separated)</Label><Input id="t-deps" value={deps} onChange={(e) => setDeps(e.target.value)} placeholder="TASK-001" /></div>
          <div><Label htmlFor="t-con">Builds on contracts</Label><Input id="t-con" value={contracts} onChange={(e) => setContracts(e.target.value)} placeholder={refs[0] ?? "CON-001@1"} list="contract-refs" /><datalist id="contract-refs">{refs.map((r) => <option key={r} value={r} />)}</datalist></div>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-muted"><input type="checkbox" checked={planningOnly} onChange={(e) => setPlanningOnly(e.target.checked)} className="accent-[var(--color-honey)]" /> Planning only (research or design; needs no approved contracts)</label>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="honey" disabled={op.busy === "new-task" || !title.trim()}>Create task</Button></div>
      </Card>
    </motion.form>
  );
}

// ---- Contracts ---------------------------------------------------------------------

export function ContractsTab({ room, plan, reload, isLeader, error }: PlanProps) {
  const [sel, setSel] = useState<string | null>(null);
  if (!plan) return <PlanLoading error={error} />;
  if (plan.contracts.length === 0) {
    return <Empty icon={<FileCode2 />} title="No contracts yet" body="When agents need a shared interface (an endpoint, a type, an enum) they call propose_contract. Consumers acknowledge it, you approve it, and only then can dependent tasks start." />;
  }
  const c = plan.contracts.find((x) => x.id === sel) ?? plan.contracts[0]!;
  return (
    <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
      <nav aria-label="Contracts" className="grid content-start gap-2">
        {plan.contracts.map((x) => {
          const approved = [...x.versions].reverse().find((v) => v.status === "approved");
          const review = x.versions.find((v) => v.status === "review");
          return (
            <button key={x.id} onClick={() => setSel(x.id)} aria-current={x.id === c.id ? "true" : undefined} className={cn("relative grid gap-1 rounded-xl border p-3 text-left transition-colors", x.id === c.id ? "border-honey/50 bg-honey/[0.07]" : "border-line bg-bg/40 hover:border-honey/30")}>
              <span className="flex items-center gap-2"><IdChip id={x.id} /><span className="truncate text-[14px] font-semibold">{x.name}</span></span>
              <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
                <span className="font-mono">{x.kind}</span>
                {approved ? <Badge tone="honey">v{approved.version} approved</Badge> : <Badge tone="ghost">not approved</Badge>}
                {review && <Badge tone={review.breaking ? "danger" : "violet"}>v{review.version} {review.breaking ? "breaking" : "in review"}</Badge>}
              </span>
            </button>
          );
        })}
      </nav>
      <ContractDetail key={c.id} c={c} plan={plan} room={room} reload={reload} isLeader={isLeader} />
    </div>
  );
}

function ContractDetail({ c, plan, room, reload, isLeader }: { c: Contract; plan: Planning; room: RoomRef; reload: () => Promise<void>; isLeader: boolean }) {
  const now = useNow();
  const op = usePlanOp(room, reload);
  const latest = c.versions[c.versions.length - 1]!;
  const [vn, setVn] = useState<number | null>(null); // null = follow the latest version
  const v = c.versions.find((x) => x.version === vn) ?? latest;
  const acked = new Set(v.acks.map((a) => a.component));
  const pending = v.consumers.filter((x) => !acked.has(x));
  const impact = useMemo(() => plan.tasks.filter((t) => t.status !== "completed" && t.status !== "cancelled" && t.requiredContracts.some((r) => r.startsWith(`${c.id}@`))), [plan.tasks, c.id]);
  const blocked = v.breaking && pending.length ? `Breaking change: waiting for acknowledgment from ${pending.join(", ")}.` : undefined;
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader icon={<FileCode2 />} title={<span className="flex items-center gap-2">{c.name} <span className="font-mono text-[12px] font-normal text-faint">{c.id} · {c.kind}</span></span>} subtitle={v.summary} />
      <CardBody className="grid gap-5">
        <div role="tablist" aria-label="Versions" className="flex flex-wrap gap-1.5">
          {c.versions.map((x) => (
            <button key={x.version} role="tab" aria-selected={x.version === v.version} onClick={() => setVn(x.version)} className={cn("inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition-colors", x.version === v.version ? "border-honey/60 bg-honey/10 text-ink" : "border-line-2 text-muted hover:text-ink")}>
              <span className="font-mono font-semibold">v{x.version}</span>
              <span className={cn("size-1.5 rounded-full", x.status === "approved" ? "bg-honey" : x.status === "review" ? "bg-violet" : x.status === "rejected" ? "bg-danger" : "bg-faint")} />
              <span className="capitalize">{x.status}</span>
              {x.breaking && <AlertTriangle className="size-3 text-danger" />}
            </button>
          ))}
        </div>

        <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] md:items-center">
          <Side title="Producers" items={v.producers.map((p) => ({ name: p, ok: true, note: "implements" }))} />
          <ArrowRight className="mx-auto hidden size-5 text-honey md:block" />
          <Side title="Consumers" items={v.consumers.map((p) => ({ name: p, ok: acked.has(p), note: acked.has(p) ? `acknowledged by ${v.acks.find((a) => a.component === p)?.by.displayName ?? "?"}` : "not acknowledged" }))} empty="No consumers" />
        </div>

        {v.changes.length > 0 && (
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">Changes from v{v.baseVersion} (computed by HiveLink)</p>
            <ul className="grid gap-1 rounded-xl border border-line bg-bg/50 p-2">
              {v.changes.map((ch) => (
                <li key={`${ch.path}-${ch.change}`} className="flex items-center gap-2 rounded-md px-2 py-1 text-[12.5px]">
                  <Badge tone={ch.breaking ? "danger" : "muted"}>{ch.breaking ? "breaking" : "safe"}</Badge>
                  <code className="font-mono text-ink-2">{ch.path}</code>
                  <span className="text-muted">{ch.change}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">Spec</p>
          <pre className="hl-scroll max-h-[320px] overflow-auto rounded-xl border border-line bg-bg/70 p-3 font-mono text-[12px] leading-relaxed text-ink-2">{JSON.stringify(v.spec, null, 2)}</pre>
        </div>

        {impact.length > 0 && (
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">Tasks that build on {c.id}</p>
            <ul className="grid gap-1.5">
              {impact.map((t) => {
                const ref = t.requiredContracts.find((r) => r.startsWith(`${c.id}@`))!;
                const refV = c.versions.find((x) => `${c.id}@${x.version}` === ref);
                const stale = refV?.status === "superseded";
                return (
                  <li key={t.id} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <IdChip id={t.id} tone="muted" /> <span className="text-ink-2">{t.title}</span>
                    <span className={cn("font-mono text-[11px]", stale ? "text-danger" : "text-violet")}>{ref}{stale ? " (stale, needs recheck)" : ""}</span>
                    <span className="text-faint">{t.status}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <ChecksSection c={c} plan={plan} now={now} />

        <div className="border-t border-line pt-4"><Reviews reviews={v.reviews} now={now} /></div>
        {v.decision && (
          <p className={cn("border-l-2 pl-3 text-[13px]", v.decision.outcome === "approved" ? "border-honey" : "border-danger")}>
            <span className="font-medium">{v.decision.outcome === "approved" ? "Approved" : "Rejected"} by {v.decision.by.displayName}</span> <span className="text-faint">· {relativeTime(v.decision.at, now)}</span>
            <br /><span className="italic text-muted">{v.decision.rationale}</span>
          </p>
        )}
        {!op.offline && (v.status === "review" || v.status === "approved") && pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-muted">Acknowledge for</span>
            {pending.map((p) => <Button key={p} size="sm" disabled={op.busy !== null} onClick={() => void op.run(`a-${v.version}`, { op: "contract.ack", contractId: c.id, version: v.version, component: p })}><Check /> {p}</Button>)}
          </div>
        )}
        {v.status === "review" && !op.offline && <ReviewBox busy={op.busy === `r-${v.version}`} onReview={(verdict, comment) => void op.run(`r-${v.version}`, { op: "contract.review", contractId: c.id, version: v.version, verdict, comment })} />}
        {v.status === "review" && isLeader && !op.offline && <DecideBox label={`${c.id}@${v.version}`} blocked={blocked} busy={op.busy === `d-${v.version}`} onDecide={(outcome, rationale) => void op.run(`d-${v.version}`, { op: "contract.decide", contractId: c.id, version: v.version, outcome, rationale })} />}
        {op.error && <ErrorLine msg={op.error.msg} />}
      </CardBody>
    </Card>
  );
}

/** Latest `hivelink check` results that cover this contract, per teammate and component. */
function ChecksSection({ c, plan, now }: { c: Contract; plan: Planning; now: number }) {
  const approved = [...c.versions].reverse().find((v) => v.status === "approved");
  const rows = (plan.checks ?? []).flatMap((rec) => rec.results.filter((r) => r.contract.startsWith(`${c.id}@`)).map((r) => ({ rec, r })));
  return (
    <div>
      <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">Code checks (hivelink check)</p>
      {rows.length === 0 ? (
        <p className="text-[12.5px] text-faint">No one has checked code against {c.id} yet. Agents call validate_implementation; people run hivelink check.</p>
      ) : (
        <ul className="grid gap-1.5">
          {rows.map(({ rec, r }) => {
            const stale = approved !== undefined && r.contract !== `${c.id}@${approved.version}`;
            const tone = stale ? "violet" : r.status === "pass" ? "honey" : r.status === "fail" ? "danger" : "muted";
            const label = stale ? "needs revalidation" : r.status === "pass" ? "passed" : r.status === "fail" ? `failed (${r.errors})` : "not verified";
            return (
              <li key={`${rec.by.memberId}-${rec.component ?? ""}-${r.contract}`} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <Badge tone={tone}>{label}</Badge>
                <span className="text-ink-2">{rec.by.displayName}{rec.component ? ` · ${rec.component}` : ""}</span>
                <span className="font-mono text-[11px] text-violet">{r.contract}</span>
                {rec.commit && <span className="font-mono text-[11px] text-faint">{rec.commit.slice(0, 7)}</span>}
                <span className="text-[11px] text-faint">{relativeTime(rec.at, now)}</span>
                {stale && <span className="text-[11px] text-faint">checked against an older version than {c.id}@{approved.version}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Side({ title, items, empty }: { title: string; items: { name: string; ok: boolean; note: string }[]; empty?: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg/40 p-3">
      <p className="mb-2 text-[11px] font-medium uppercase tracking-[0.1em] text-muted">{title}</p>
      {items.length === 0 ? (
        <p className="text-[12.5px] text-faint">{empty}</p>
      ) : (
        <ul className="grid gap-1.5">
          {items.map((i) => (
            <li key={i.name} className="flex items-center gap-2 text-[13px]">
              <span className={cn("grid size-5 place-items-center rounded-md", i.ok ? "bg-honey/15 text-honey" : "border border-dashed border-line-2 text-faint")}>{i.ok ? <Check className="size-3" /> : <Hourglass className="size-3" />}</span>
              <span className="font-medium text-ink-2">{i.name}</span>
              <span className="truncate text-[11.5px] text-faint">{i.note}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
