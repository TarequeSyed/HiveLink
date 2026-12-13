"use client";

import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";
import type { Connection, Presence } from "@/lib/api";
import { cn, initials } from "@/lib/utils";

export function HiveMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <defs>
        <linearGradient id="hm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="0.55" stopColor="#f5b301" />
          <stop offset="1" stopColor="#b77900" />
        </linearGradient>
      </defs>
      <path d="M16 2.5l5.2 3v6L16 14.5l-5.2-3v-6z" fill="url(#hm)" />
      <path d="M10.4 14.6l5.2 3v6l-5.2 3-5.2-3v-6z" fill="url(#hm)" opacity=".85" />
      <path d="M21.6 14.6l5.2 3v6l-5.2 3-5.2-3v-6z" fill="url(#hm)" opacity=".65" />
    </svg>
  );
}

const HEX = "polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0% 50%)";

function hue(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** Hexagonal avatar with initials; warm hue derived from the id, the leader gets pure honey. */
export function HexAvatar({ name, seed, leader, size = 36 }: { name: string; seed: string; leader?: boolean; size?: number }) {
  const h = 25 + (hue(seed) % 50); // stay in the amber/orange family
  const bg = leader ? "linear-gradient(140deg,#ffe08a,#f5b301 55%,#b77900)" : `linear-gradient(140deg,hsl(${h} 45% 30%),hsl(${h + 8} 40% 18%))`;
  return (
    <span
      aria-hidden
      className="relative grid shrink-0 place-items-center font-semibold"
      style={{ width: size, height: size * 0.92, clipPath: HEX, background: bg, color: leader ? "#1a1203" : "#f4efe5", fontSize: size * 0.36 }}
    >
      {initials(name)}
    </span>
  );
}

const PRESENCE: Record<Presence, { label: string; dot: string }> = {
  online: { label: "Online", dot: "bg-honey shadow-[0_0_10px_var(--color-honey)]" },
  offline: { label: "Offline", dot: "bg-faint" },
  unknown: { label: "Not seen yet", dot: "border border-dashed border-muted bg-transparent" },
};

export function PresenceDot({ presence, withLabel }: { presence: Presence; withLabel?: boolean }) {
  const p = PRESENCE[presence];
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
      <span className="relative grid size-2.5 place-items-center">
        {presence === "online" && <span className="absolute inset-0 animate-ping rounded-full bg-honey/50" />}
        <span className={cn("relative size-2 rounded-full", p.dot)} />
      </span>
      {withLabel ? p.label : <span className="sr-only">{p.label}</span>}
    </span>
  );
}

export const CONNECTION: Record<Connection, { label: string; tone: string; hint: string }> = {
  online: { label: "Live", tone: "text-honey-2", hint: "Connected to the host. Changes arrive instantly." },
  connecting: { label: "Connecting", tone: "text-violet", hint: "Connecting to the host server..." },
  reconnecting: { label: "Reconnecting", tone: "text-violet", hint: "Lost the host. Retrying automatically; showing last known data." },
  revoked: { label: "Revoked", tone: "text-danger", hint: "This computer's access was revoked. Run: hivelink reconnect" },
  stopped: { label: "Stopped", tone: "text-muted", hint: "The connection is stopped." },
};

export function ConnectionPill({ state, compact }: { state: Connection; compact?: boolean }) {
  const c = CONNECTION[state];
  const live = state === "online";
  return (
    <span role="status" aria-live="polite" title={c.hint} className={cn("inline-flex items-center gap-2 rounded-full border border-line-2 bg-raise/80 px-2.5 py-1 text-[12px] font-medium", c.tone)}>
      <span className="relative grid size-2.5 place-items-center">
        {live && <span className="absolute inset-0 animate-ping rounded-full bg-honey/60" />}
        <span className={cn("relative size-2 rounded-full", live ? "bg-honey" : state === "revoked" ? "bg-danger" : "bg-violet animate-breathe")} />
      </span>
      {!compact && c.label}
    </span>
  );
}

/** Animated number that counts to its value. */
export function CountUp({ value, className }: { value: number; className?: string }) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(reduce ? value : 0);
  const text = useTransform(mv, (v) => Math.round(v).toLocaleString());
  useEffect(() => {
    if (reduce) {
      mv.set(value);
      return;
    }
    const c = animate(mv, value, { duration: 0.9, ease: [0.22, 1, 0.36, 1] });
    return () => c.stop();
  }, [value, reduce, mv]);
  return <motion.span className={cn("tabular-nums", className)}>{text}</motion.span>;
}

/** Copies text and briefly shows a confirmation. */
export function useCopy() {
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };
}
