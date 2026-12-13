"use client";

import { AnimatePresence, motion } from "motion/react";
import { Bot, Check, Copy, GitBranch, Globe, KeyRound, Laptop, Plus, Radio, ScrollText, Server, Sparkles, Trash2, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, useNow, useResource, type Activity, type Invite, type InviteCreated, type MemoryView, type Overview, type RoomRef } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { ActivityItem } from "./activity-item";
import { CountUp, HexAvatar, PresenceDot, useCopy } from "./bits";
import { HiveViz } from "./hive-viz";

const rise = (i: number) => ({ initial: { opacity: 0, y: 12, filter: "blur(8px)" }, animate: { opacity: 1, y: 0, filter: "blur(0px)" }, transition: { duration: 0.6, delay: 0.05 * i, ease: [0.22, 1, 0.36, 1] as const } });

export function OverviewView({ room, overview, memory, activity, onNavigate }: { room: RoomRef; overview: Overview | undefined; memory: MemoryView | undefined; activity: Activity | undefined; onNavigate: (tab: string) => void }) {
  const now = useNow();
  if (!overview) return <OverviewSkeleton />;
  const r = overview.room;
  // When this computer is not connected, presence is only last known: never show it as live.
  const stale = overview.stale || room.connection !== "online";
  const sessions = stale ? r.sessions.map((s) => ({ ...s, presence: s.presence === "online" ? ("offline" as const) : s.presence })) : r.sessions;
  const online = stale ? 0 : r.sessions.filter((s) => s.presence === "online").length;
  const lastKnownOnline = r.sessions.filter((s) => s.presence === "online").length;
  const nameOf = (uid: string) => r.members.find((m) => m.uid === uid)?.displayName ?? "someone";
  const decisions = memory?.memory?.decisions.filter((d) => d.status === "active").length ?? 0;

  return (
    <div className="grid grid-cols-1 gap-5">
      {/* Hero */}
      <motion.div {...rise(0)}>
        <Card className="overflow-hidden">
          <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-[420px] rounded-full bg-honey/10 blur-3xl" />
          <div className="relative grid grid-cols-1 gap-6 p-6 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] md:p-8">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="honey">{r.you.role === "leader" ? "You lead this room" : "Member"}</Badge>
                {room.isHostHere ? <Badge tone="violet"><Server className="size-3" /> Hosted on this computer</Badge> : <Badge tone="muted"><Globe className="size-3" /> Connected to the host</Badge>}
              </div>
              <h1 className="mt-4 text-[clamp(30px,4vw,44px)] font-semibold leading-[1.02] tracking-[-0.045em] text-ink">{r.name}</h1>
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted">
                <span className="inline-flex items-center gap-1.5"><GitBranch className="size-3.5 text-honey" />{r.repo?.remote ?? "Not tied to a repository"}</span>
                <span className="inline-flex min-w-0 items-center gap-1.5 break-all font-mono text-[12px]"><Radio className="size-3.5 text-honey" />{room.publicUrl ?? room.serverUrl}</span>
              </div>
              <p className="mt-6 max-w-[46ch] text-[15px] leading-relaxed text-ink-2">
                {stale
                  ? `Not connected to the host. Last known: ${lastKnownOnline} agent${lastKnownOnline === 1 ? " was" : "s were"} online. This view is not live.`
                  : online === 0
                    ? "No agents are connected right now. Everything here is live from the host."
                    : `${online} agent${online === 1 ? " is" : "s are"} connected and sharing one memory. Everything here is live from the host.`}
              </p>
            </div>
            <div className="relative h-[220px] md:h-[250px]">
              <div className={cn("h-full transition-[filter,opacity] duration-700", stale && "opacity-50 grayscale")}><HiveViz sessions={sessions} members={r.members} thisSessionId={overview.thisSessionId} /></div>
            </div>
          </div>
        </Card>
      </motion.div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat i={1} icon={<Users />} label="People" value={r.members.length} hint={`${r.members.filter((m) => m.role === "leader").length} leader`} />
        <Stat i={2} icon={<Bot />} label="Agents online" value={online} suffix={`/ ${r.sessions.length}`} hint={stale ? "unknown while disconnected" : "by observed heartbeat"} glow={online > 0} />
        <Stat i={3} icon={<Sparkles />} label="Active decisions" value={decisions} hint="in shared memory" onClick={() => onNavigate("memory")} />
        <Stat i={4} icon={<ScrollText />} label="Revision" value={room.revision ?? r.revision} hint={room.lastSync ? `memory synced ${relativeTime(room.lastSync, now)}` : "not synced yet"} />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* People and their agents */}
        <motion.div {...rise(5)}>
          <Card>
            <CardHeader icon={<Users />} title="People and their agents" subtitle="Humans and each of their agent sessions, shown separately." />
            <CardBody className="grid gap-3">
              {r.members.map((m) => {
                const mine = sessions.filter((s) => s.memberUid === m.uid);
                return (
                  <div key={m.uid} className="rounded-xl border border-line bg-bg/40 p-3.5">
                    <div className="flex items-center gap-3">
                      <HexAvatar name={m.displayName} seed={m.uid} leader={m.role === "leader"} />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 truncate text-[14px] font-medium text-ink">
                          {m.displayName}
                          {m.uid === r.you.uid && <span className="text-[11px] font-normal text-faint">(you)</span>}
                        </p>
                        <p className="text-[12px] text-faint">joined {relativeTime(m.joinedAt, now)}</p>
                      </div>
                      <Badge tone={m.role === "leader" ? "honey" : "muted"}>{m.role}</Badge>
                    </div>
                    <div className="mt-3 grid gap-1.5 pl-[48px]">
                      {mine.length === 0 && <p className="text-[12.5px] text-faint">No agent session yet.</p>}
                      {mine.map((s) => (
                        <div key={s.sessionId} className={cn("flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5", s.sessionId === overview.thisSessionId ? "border-honey/30 bg-honey/[0.04]" : "border-line bg-panel/50")}>
                          <Laptop className="size-3.5 shrink-0 text-muted" />
                          <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{s.label}</span>
                          {s.reportedStatus && <span className="hidden max-w-[40%] truncate rounded-md bg-violet/10 px-1.5 py-0.5 text-[11px] text-violet sm:inline">{s.reportedStatus}</span>}
                          {s.sessionId === overview.thisSessionId && <span className="text-[11px] text-honey">this computer</span>}
                          {stale ? <span className="text-[12px] text-faint">last seen</span> : <PresenceDot presence={s.presence} withLabel />}
                          <span className="hidden w-16 text-right text-[11px] text-faint md:inline">{s.lastSeen ? relativeTime(s.lastSeen, now) : ""}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </CardBody>
          </Card>
        </motion.div>

        <div className="grid content-start gap-5">
          {r.you.role === "leader" && (
            <motion.div {...rise(6)}>
              <InvitesCard room={room} disabled={stale} />
            </motion.div>
          )}
          <motion.div {...rise(7)}>
            <Card>
              <CardHeader icon={<ScrollText />} title="Recent activity" action={<Button size="sm" variant="ghost" onClick={() => onNavigate("activity")}>See all</Button>} />
              <CardBody>
                {!activity || activity.events.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-faint">Nothing has happened yet.</p>
                ) : (
                  <div className="relative">
                    <span aria-hidden className="absolute bottom-4 left-4 top-2 w-px bg-line" />
                    {activity.events.slice(0, 6).map((ev) => (
                      <ActivityItem key={ev.revision} ev={ev} nameOf={nameOf} now={now} compact />
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

function Stat({ i, icon, label, value, suffix, hint, glow, onClick }: { i: number; icon: ReactNode; label: string; value: number; suffix?: string; hint: string; glow?: boolean; onClick?: () => void }) {
  const cls = cn("hl-panel group relative w-full overflow-hidden rounded-2xl p-4 text-left", onClick && "cursor-pointer transition-colors hover:border-honey/40", glow && "hl-glow-ring");
  const inner = (
    <>
      <div aria-hidden className="pointer-events-none absolute -right-8 -top-8 size-24 rounded-full bg-honey/0 blur-2xl transition-colors duration-500 group-hover:bg-honey/15" />
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium uppercase tracking-[0.08em] text-muted">{label}</span>
        <span className="text-honey [&_svg]:size-4">{icon}</span>
      </div>
      <p className="mt-3 text-[30px] font-semibold leading-none tracking-[-0.04em] text-ink">
        <CountUp value={value} />
        {suffix && <span className="ml-1 text-[16px] font-medium text-faint">{suffix}</span>}
      </p>
      <p className="mt-2 truncate text-[12px] text-faint">{hint}</p>
    </>
  );
  return (
    <motion.div {...rise(i)}>
      {onClick ? (
        <button type="button" onClick={onClick} className={cls}>
          {inner}
        </button>
      ) : (
        <div className={cls}>{inner}</div>
      )}
    </motion.div>
  );
}

function InvitesCard({ room, disabled }: { room: RoomRef; disabled: boolean }) {
  const now = useNow();
  const copy = useCopy();
  const list = useResource(`inv-${room.id}`, () => api<{ invites: Invite[] }>(`/api/rooms/${room.id}/invites`));
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const active = (list.data?.invites ?? []).filter((i) => !i.revoked && Date.parse(i.expiresAt) > now && i.uses < i.maxUses);

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      setCreated(await api<InviteCreated>(`/api/rooms/${room.id}/invites`, { method: "POST", body: { ttlMinutes: 240, maxUses: 10 } }));
      await list.reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not create an invite");
    } finally {
      setBusy(false);
    }
  };
  const doCopy = async (what: string, text: string) => {
    if (await copy(text)) {
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    }
  };
  const revoke = async (id: string) => {
    try {
      await api(`/api/rooms/${room.id}/invites/${id}`, { method: "DELETE" });
      if (created?.inviteId === id) setCreated(null);
      await list.reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not revoke");
    }
  };

  return (
    <Card>
      <CardHeader icon={<KeyRound />} title="Invite teammates" subtitle="Codes expire and have limited uses." action={<Button size="sm" variant="honey" onClick={() => void create()} disabled={busy || disabled}><Plus /> New invite</Button>} />
      <CardBody className="grid gap-3">
        {err && <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{err}</p>}
        <AnimatePresence>
          {created && (
            <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} className="hl-glow-ring rounded-xl bg-honey/[0.05] p-4">
              <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-honey">New invite code</p>
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="font-mono text-[26px] font-semibold tracking-[0.12em] text-ink">{created.code}</span>
                <Button size="sm" onClick={() => void doCopy("code", created.code)}>{copied === "code" ? <Check /> : <Copy />} Code</Button>
              </div>
              {created.link ? (
                <div className="mt-3 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-bg/60 px-2.5 py-1.5 font-mono text-[11.5px] text-ink-2">hivelink join &quot;{created.link}&quot;</code>
                  <Button size="sm" onClick={() => void doCopy("link", `hivelink join "${created.link}"`)}>{copied === "link" ? <Check /> : <Copy />} Command</Button>
                </div>
              ) : (
                <p className="mt-2 text-[12px] text-muted">Teammates signed in with Google can run <code className="font-mono text-ink-2">hivelink join {created.code}</code>.</p>
              )}
              <p className="mt-2 text-[11.5px] text-faint">Expires {relativeTime(created.expiresAt, now).replace(" ago", "")} · up to {created.maxUses} uses · shown once</p>
            </motion.div>
          )}
        </AnimatePresence>
        {list.error && !list.data ? (
          <p className="text-[12.5px] text-muted">Invites unavailable: {list.error.message}</p>
        ) : list.loading && !list.data ? (
          <Skeleton className="h-10" />
        ) : active.length === 0 ? (
          <p className="text-[12.5px] text-faint">No active invites.</p>
        ) : (
          active.map((i) => (
            <div key={i.inviteId} className="flex items-center gap-3 rounded-lg border border-line bg-bg/40 px-3 py-2">
              <span className="font-mono text-[12px] text-ink-2">{i.inviteId.slice(0, 12)}</span>
              <span className="flex-1 text-[12px] text-faint">{i.uses}/{i.maxUses} used · expires {new Date(i.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
              <Button size="icon" variant="ghost" aria-label="Revoke invite" onClick={() => void revoke(i.inviteId)}><Trash2 /></Button>
            </div>
          ))
        )}
      </CardBody>
    </Card>
  );
}

function OverviewSkeleton() {
  return (
    <div className="grid gap-5" aria-busy>
      <Skeleton className="h-[280px] rounded-2xl" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[112px] rounded-2xl" />)}</div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"><Skeleton className="h-[320px] rounded-2xl" /><Skeleton className="h-[320px] rounded-2xl" /></div>
    </div>
  );
}
