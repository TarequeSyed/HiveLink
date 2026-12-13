"use client";

import { Bot, Crown, FileText, KeyRound, LogIn, LogOut, MessageSquare, ScrollText, ShieldOff, Sparkles, UserMinus, type LucideIcon } from "lucide-react";
import type { RoomEvent } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

interface Described {
  icon: LucideIcon;
  tone: string;
  title: string;
  detail?: string;
}

export function describe(ev: RoomEvent, nameOf: (uid: string) => string): Described {
  const who = ev.item?.author.displayName ?? nameOf(ev.actorUid);
  const d = ev.data;
  switch (ev.type) {
    case "decision": {
      const v = Number(d["version"] ?? ev.item?.decisionVersion ?? 1);
      return { icon: Sparkles, tone: "text-honey", title: `${who} ${v > 1 ? "updated" : "recorded"} ${String(d["decisionId"] ?? "a decision")}${v > 1 ? ` (v${v})` : ""}`, detail: ev.item?.title ? `${ev.item.title}: ${ev.item.body}` : ev.item?.body };
    }
    case "message":
      return { icon: MessageSquare, tone: "text-ink-2", title: `${who} sent a message`, ...(ev.item ? { detail: ev.item.body } : {}) };
    case "memory.brief":
      return { icon: FileText, tone: "text-honey", title: `${who} updated the project brief to v${String(d["version"] ?? "?")}` };
    case "room.created":
      return { icon: Crown, tone: "text-honey", title: `${who} created the room`, ...(d["name"] ? { detail: String(d["name"]) } : {}) };
    case "member.joined":
      return { icon: LogIn, tone: "text-violet", title: `${String(d["displayName"] ?? who)} joined the room` };
    case "member.left":
      return { icon: LogOut, tone: "text-muted", title: `${nameOf(String(d["uid"] ?? ev.actorUid))} left the room` };
    case "member.removed":
      return { icon: UserMinus, tone: "text-danger", title: `${nameOf(String(d["uid"] ?? ""))} was removed by ${who}` };
    case "invite.created":
      return { icon: KeyRound, tone: "text-muted", title: `${who} created an invite` };
    case "invite.revoked":
      return { icon: ShieldOff, tone: "text-muted", title: `${who} revoked an invite` };
    case "session.created":
      return { icon: Bot, tone: "text-violet", title: `${who} connected an agent session`, ...(d["label"] ? { detail: String(d["label"]) } : {}) };
    case "session.revoked":
      return { icon: ShieldOff, tone: "text-danger", title: `An agent session was revoked by ${who}` };
    default:
      return { icon: ScrollText, tone: "text-muted", title: ev.type };
  }
}

export function ActivityItem({ ev, nameOf, now, compact }: { ev: RoomEvent; nameOf: (uid: string) => string; now: number; compact?: boolean }) {
  const x = describe(ev, nameOf);
  const Icon = x.icon;
  return (
    <div className="group relative flex gap-3">
      <span className={cn("relative z-[1] mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-line-2 bg-raise [&_svg]:size-4", x.tone)}>
        <Icon />
      </span>
      <div className="min-w-0 flex-1 pb-4">
        <div className="flex items-baseline justify-between gap-3">
          <p className="truncate text-[13.5px] font-medium text-ink">{x.title}</p>
          <span className="shrink-0 font-mono text-[11px] text-faint" title={new Date(ev.at).toLocaleString()}>
            r{ev.revision} · {relativeTime(ev.at, now)}
          </span>
        </div>
        {x.detail && <p className={cn("mt-1 text-[13px] leading-relaxed text-muted", compact ? "line-clamp-1" : "line-clamp-3 whitespace-pre-wrap")}>{x.detail}</p>}
      </div>
    </div>
  );
}
