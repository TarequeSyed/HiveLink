"use client";

import { motion, useReducedMotion } from "motion/react";
import type { Member, Session } from "@/lib/api";
import { initials } from "@/lib/utils";

const R = 30; // hex radius
const W = Math.sqrt(3) * R;

/** Axial coordinates for a compact spiral of hex cells around the center. */
function spiral(n: number): [number, number][] {
  const out: [number, number][] = [[0, 0]];
  const dirs: [number, number][] = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  for (let ring = 1; out.length < n; ring++) {
    let q = -ring;
    let r = ring;
    for (const [dq, dr] of dirs) {
      for (let i = 0; i < ring && out.length < n; i++) {
        out.push([q, r]);
        q += dq;
        r += dr;
      }
    }
  }
  return out.slice(0, n);
}

const hexPath = (cx: number, cy: number, r: number) =>
  Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 180) * (60 * i - 30);
    return `${i === 0 ? "M" : "L"}${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join("") + "Z";

/**
 * "The hive": one cell per agent session, lit honey when online. Empty cells around
 * them give the comb its shape. Pure SVG; it holds still under reduced motion.
 */
export function HiveViz({ sessions, members, thisSessionId }: { sessions: Session[]; members: Member[]; thisSessionId: string }) {
  const reduce = useReducedMotion();
  const cells = spiral(Math.max(19, sessions.length + 7));
  const nameOf = (uid: string) => members.find((m) => m.uid === uid)?.displayName ?? "?";
  const placed = cells.map(([q, r], i) => ({ x: W * (q + r / 2), y: 1.5 * R * r, s: sessions[i] }));
  const xs = placed.map((p) => p.x);
  const ys = placed.map((p) => p.y);
  const pad = R + 6;
  const vb = `${Math.min(...xs) - pad} ${Math.min(...ys) - pad} ${Math.max(...xs) - Math.min(...xs) + 2 * pad} ${Math.max(...ys) - Math.min(...ys) + 2 * pad}`;

  return (
    <svg viewBox={vb} role="img" aria-label={`${sessions.filter((s) => s.presence === "online").length} of ${sessions.length} agents online`} className="h-full w-full">
      <defs>
        <radialGradient id="cellOn" cx="50%" cy="40%" r="65%">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="0.6" stopColor="#f5b301" />
          <stop offset="1" stopColor="#a86c00" />
        </radialGradient>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {placed.map((p, i) => {
        const s = p.s;
        const on = s?.presence === "online";
        const mine = s?.sessionId === thisSessionId;
        const d = hexPath(p.x, p.y, R - 3);
        if (!s) {
          return <motion.path key={i} d={d} fill="rgba(245,179,1,0.025)" stroke="rgba(245,179,1,0.13)" strokeWidth={1} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.02 * i }} />;
        }
        return (
          <g key={s.sessionId}>
            <motion.path
              d={d}
              fill={on ? "url(#cellOn)" : "rgba(255,255,255,0.03)"}
              stroke={on ? "#ffd257" : s.presence === "unknown" ? "rgba(154,144,129,0.6)" : "rgba(154,144,129,0.35)"}
              strokeDasharray={s.presence === "unknown" ? "4 4" : undefined}
              strokeWidth={mine ? 2.5 : 1.25}
              filter={on ? "url(#glow)" : undefined}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={on && !reduce ? { opacity: [0.85, 1, 0.85], scale: 1 } : { opacity: 1, scale: 1 }}
              transition={on && !reduce ? { opacity: { duration: 2.6, repeat: Infinity, ease: "easeInOut", delay: i * 0.2 }, scale: { type: "spring", stiffness: 260, damping: 20 } } : { type: "spring", stiffness: 260, damping: 20 }}
              style={{ transformOrigin: `${p.x}px ${p.y}px` }}
            >
              <title>{`${nameOf(s.memberUid)}: ${s.label} (${s.presence})${mine ? " - this computer" : ""}`}</title>
            </motion.path>
            <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fontWeight="700" fill={on ? "#1a1203" : "#9a9081"} style={{ pointerEvents: "none" }}>
              {initials(nameOf(s.memberUid))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
