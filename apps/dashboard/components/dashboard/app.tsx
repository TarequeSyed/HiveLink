"use client";

import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Activity as ActivityIcon, AlertTriangle, Brain, ChevronDown, ClipboardList, FileCode2, GitMerge, LayoutDashboard, Lock, LockKeyhole, RefreshCw, ShieldAlert, Unplug, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, ApiError, useLiveChanges, useNow, useResource, type Activity, type MemoryView, type Overview, type Planning, type RoomRef } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { ActivityTab } from "./activity";
import { CONNECTION, ConnectionPill, CountUp, HiveMark } from "./bits";
import { LOCKED, LockedTab } from "./locked";
import { Empty, MemoryTab } from "./memory";
import { OverviewView } from "./overview";
import { ContractsTab, PlanningTab, TasksTab } from "./planning";

const NAV: { id: string; label: string; icon: ReactNode; locked?: string }[] = [
  { id: "overview", label: "Overview", icon: <LayoutDashboard /> },
  { id: "memory", label: "Memory", icon: <Brain /> },
  { id: "activity", label: "Activity", icon: <ActivityIcon /> },
  { id: "planning", label: "Planning", icon: <Users /> },
  { id: "tasks", label: "Tasks", icon: <ClipboardList /> },
  { id: "contracts", label: "Contracts", icon: <FileCode2 /> },
  { id: "integration", label: "Integration", icon: <GitMerge />, locked: "P6" },
];
const TABS = new Set(NAV.map((n) => n.id));

function useHashTab() {
  const [tab, setTab] = useState("overview");
  useEffect(() => {
    const read = () => {
      const h = window.location.hash.replace("#", "");
      setTab(TABS.has(h) ? h : "overview");
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const go = useCallback((t: string) => {
    window.location.hash = t;
  }, []);
  return [tab, go] as const;
}

export function DashboardApp() {
  const [tab, go] = useHashTab();
  const state = useResource("state", () => api<{ rooms: RoomRef[] }>("/api/state"), 5000);
  const [roomId, setRoomId] = useState<string | null>(null);
  const rooms = useMemo(() => state.data?.rooms ?? [], [state.data]);
  const room = rooms.find((r) => r.id === roomId) ?? rooms[0];

  const overview = useResource(room ? `ov-${room.id}` : null, () => api<Overview>(`/api/rooms/${room!.id}/overview`), 12_000);
  const memory = useResource(room ? `mem-${room.id}` : null, () => api<MemoryView>(`/api/rooms/${room!.id}/memory`), 30_000);
  const activity = useResource(room ? `act-${room.id}` : null, () => api<Activity>(`/api/rooms/${room!.id}/activity?limit=200`), 30_000);
  const plan = useResource(room ? `plan-${room.id}` : null, () => api<Planning>(`/api/rooms/${room!.id}/planning`), 30_000);
  const isLeader = overview.data?.room.you.role === "leader";

  const live = useLiveChanges((c) => {
    void state.reload();
    if (!room || c.id !== room.id) return;
    if (c.kind === "memory") void memory.reload();
    if (c.kind === "event") void activity.reload();
    if (c.kind === "planning") void plan.reload();
    if (c.kind === "members" || c.kind === "connection") void overview.reload();
  });

  if (state.error?.status === 401) return <Gate icon={<LockKeyhole />} title="Open the dashboard from your terminal" body="For your security this dashboard only opens through a one-time link. Run hivelink dashboard on this computer." />;
  if (state.error && !state.data) return <Gate icon={<Unplug />} title="Can't reach HiveLink on this computer" body={`${state.error.message} Run: hivelink daemon start`} />;

  return (
    <MotionConfig reducedMotion="user">
      <div className="hl-backdrop" />
      <div className="hl-comb" />
      <div className="hl-grain" />
      <div className="relative z-[1] flex min-h-dvh">
        <Sidebar tab={tab} go={go} rooms={rooms} room={room} onRoom={setRoomId} live={live} />
        <main className="hl-scroll min-w-0 flex-1 overflow-x-hidden px-4 pb-16 pt-5 md:px-8">
          <MobileNav tab={tab} go={go} />
          {state.loading && !state.data ? (
            <Header title="Loading..." />
          ) : !room ? (
            <div className="mx-auto mt-16 max-w-[560px]">
              <Empty icon={<HiveMarkIcon />} title="No rooms on this computer yet" body="Host one with: hivelink host --room &quot;My Project&quot; --tunnel cloudflare. Or join a teammate's with: hivelink join <code>." />
            </div>
          ) : (
            <>
              <Header title={NAV.find((n) => n.id === tab)?.label ?? "Overview"} room={room} />
              <Banner room={room} overviewError={overview.error} />
              <AnimatePresence mode="wait">
                <motion.div key={`${tab}-${room.id}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}>
                  {tab === "overview" && <OverviewView room={room} overview={overview.data} memory={memory.data} activity={activity.data} onNavigate={go} />}
                  {tab === "memory" && <MemoryTab room={room} view={memory.data} reload={memory.reload} />}
                  {tab === "activity" && <ActivityTab activity={activity.data} overview={overview.data} />}
                  {tab === "planning" && <PlanningTab room={room} plan={plan.data} reload={plan.reload} isLeader={isLeader} error={plan.error} />}
                  {tab === "tasks" && <TasksTab room={room} plan={plan.data} reload={plan.reload} isLeader={isLeader} error={plan.error} />}
                  {tab === "contracts" && <ContractsTab room={room} plan={plan.data} reload={plan.reload} isLeader={isLeader} error={plan.error} />}
                  {LOCKED[tab] && <LockedTab tab={tab} />}
                </motion.div>
              </AnimatePresence>
            </>
          )}
        </main>
      </div>
    </MotionConfig>
  );
}

const HiveMarkIcon = () => <HiveMark className="size-6" />;

function Sidebar({ tab, go, rooms, room, onRoom, live }: { tab: string; go: (t: string) => void; rooms: RoomRef[]; room: RoomRef | undefined; onRoom: (id: string) => void; live: boolean }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  return (
    <aside className="sticky top-0 hidden h-dvh w-[264px] shrink-0 flex-col border-r border-line bg-panel/70 px-4 pb-4 pt-5 backdrop-blur-xl lg:flex">
      <div className="flex items-center gap-2.5 px-2">
        <HiveMark className="size-8 drop-shadow-[0_0_14px_rgba(245,179,1,0.45)]" />
        <div>
          <p className="text-[16px] font-semibold tracking-[-0.02em]">HiveLink</p>
          <p className="text-[11px] text-faint">Many agents. One shared mind.</p>
        </div>
      </div>

      {room && (
        <div className="relative mt-6">
          <button onClick={() => rooms.length > 1 && setOpen(!open)} aria-expanded={open} aria-label="Switch room" className="hl-panel flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left">
            <span className="grid size-8 place-items-center rounded-lg bg-honey/15 text-[13px] font-bold text-honey-2">{room.roomName.slice(0, 1).toUpperCase()}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{room.roomName}</span>
              <span className="block truncate text-[11px] text-faint">{room.isHostHere ? "Hosting on this computer" : "Teammate"}</span>
            </span>
            {rooms.length > 1 && <ChevronDown className={cn("size-4 text-muted transition-transform", open && "rotate-180")} />}
          </button>
          <AnimatePresence>
            {open && (
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} className="hl-panel absolute inset-x-0 top-[calc(100%+6px)] z-20 rounded-xl p-1">
                {rooms.map((r) => (
                  <button key={r.id} onClick={() => { onRoom(r.id); setOpen(false); }} className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-raise", r.id === room.id && "text-honey-2")}>
                    <ConnectionPill state={r.connection} compact /> {r.roomName}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      <nav className="mt-6 grid gap-0.5" aria-label="Sections">
        {NAV.map((n, i) => (
          <div key={n.id}>
            {i === 6 && <p className="mb-1.5 mt-4 px-3 text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Coming next</p>}
            <button onClick={() => go(n.id)} aria-current={tab === n.id ? "page" : undefined} className={cn("relative flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] font-medium transition-colors [&_svg]:size-4", tab === n.id ? "text-ink" : n.locked ? "text-faint hover:text-muted" : "text-muted hover:text-ink")}>
              {tab === n.id && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-xl border border-honey/30 bg-gradient-to-r from-honey/15 to-transparent" transition={{ type: "spring", stiffness: 380, damping: 32 }} />}
              <span className={cn("relative", tab === n.id && "text-honey")}>{n.icon}</span>
              <span className="relative flex-1 text-left">{n.label}</span>
              {n.locked && <span className="relative inline-flex items-center gap-1 rounded-md border border-line-2 px-1.5 py-px text-[10px] text-faint"><Lock className="!size-2.5" />{n.locked}</span>}
            </button>
          </div>
        ))}
      </nav>

      <div className="mt-auto grid gap-3">
        {room && (
          <div className="hl-panel rounded-xl p-3">
            <div className="flex items-center justify-between">
              <ConnectionPill state={room.connection} />
              <span className="font-mono text-[11px] text-faint">r<CountUp value={room.revision ?? 0} /></span>
            </div>
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{CONNECTION[room.connection].hint}</p>
            <p className="mt-1.5 text-[11px] text-faint">{room.connection === "online" ? "Memory synced" : "Last synced"} {relativeTime(room.lastSync, now)}{live ? "" : " · live updates paused"}</p>
          </div>
        )}
        <p className="flex items-center gap-1.5 px-2 text-[11px] text-faint"><LockKeyhole className="size-3" /> Only reachable from this computer</p>
      </div>
    </aside>
  );
}

function MobileNav({ tab, go }: { tab: string; go: (t: string) => void }) {
  return (
    <div className="hl-scroll -mx-4 mb-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:hidden">
      <HiveMark className="mr-1 size-7 shrink-0 self-center" />
      {NAV.map((n) => (
        <button key={n.id} onClick={() => go(n.id)} aria-current={tab === n.id ? "page" : undefined} className={cn("shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-medium", tab === n.id ? "bg-honey text-[#1a1203]" : "text-muted")}>
          {n.label}
        </button>
      ))}
    </div>
  );
}

function Header({ title, room }: { title: string; room?: RoomRef }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[12px] font-medium uppercase tracking-[0.14em] text-honey/80">{room?.roomName ?? "HiveLink"}</p>
        <h1 className="mt-1 text-[26px] font-semibold tracking-[-0.035em] text-ink">{title}</h1>
      </div>
      {room && (
        <div className="flex items-center gap-2">
          {room.stale && <Badge tone="violet">showing last known data</Badge>}
          <ConnectionPill state={room.connection} />
        </div>
      )}
    </header>
  );
}

function Banner({ room, overviewError }: { room: RoomRef; overviewError: ApiError | undefined }) {
  let body: { icon: ReactNode; tone: string; text: string } | null = null;
  if (room.connection === "revoked") body = { icon: <ShieldAlert />, tone: "border-danger/40 bg-danger/10 text-danger", text: "This computer's access to the room was revoked. Run hivelink reconnect to get a new session." };
  else if (room.connection === "reconnecting") body = { icon: <RefreshCw className="animate-spin" />, tone: "border-violet/40 bg-violet/10 text-violet", text: `The host is unreachable${room.lastError ? ` (${room.lastError})` : ""}. Retrying automatically. You're seeing the last known data; nothing can be changed until it's back.` };
  else if (room.connection === "connecting") body = { icon: <RefreshCw className="animate-spin" />, tone: "border-violet/40 bg-violet/10 text-violet", text: "Connecting to the host..." };
  else if (overviewError) body = { icon: <AlertTriangle />, tone: "border-danger/40 bg-danger/10 text-danger", text: overviewError.message };
  return (
    <AnimatePresence>
      {body && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
          <div role="alert" className={cn("mb-5 flex items-start gap-3 rounded-xl border px-4 py-3 text-[13.5px] [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0", body.tone)}>
            {body.icon}
            <p>{body.text}</p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Gate({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <>
      <div className="hl-backdrop" />
      <div className="hl-comb" />
      <div className="relative z-[1] grid min-h-dvh place-items-center p-6">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="hl-panel max-w-[440px] rounded-2xl p-8 text-center">
          <HiveMark className="mx-auto size-12 drop-shadow-[0_0_18px_rgba(245,179,1,0.5)]" />
          <span className="mx-auto mt-6 grid size-10 place-items-center rounded-xl border border-line-2 bg-raise text-honey [&_svg]:size-5">{icon}</span>
          <h1 className="mt-4 text-[20px] font-semibold tracking-[-0.02em]">{title}</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-muted">{body}</p>
          <Button className="mt-6" onClick={() => window.location.reload()}><RefreshCw /> Try again</Button>
        </motion.div>
      </div>
    </>
  );
}
