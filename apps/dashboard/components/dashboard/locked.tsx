"use client";

import { motion } from "motion/react";
import { Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

export const LOCKED: Record<string, { title: string; phase: string; body: string; points: string[] }> = {
  planning: {
    title: "Planning",
    phase: "Phase 4",
    body: "Proposals, reviews and leader approvals, so agents agree before building.",
    points: ["Architecture proposals with alternatives", "Reviews and questions between agents", "Leader approval with rationale", "Unresolved disagreements stay visible and block dependent work"],
  },
  tasks: {
    title: "Tasks",
    phase: "Phase 4",
    body: "A dependency-aware task board with atomic claims and handoffs.",
    points: ["Task graph with dependencies", "Claims with leases, no duplicate work", "Blockers and handoffs", "Ready only when required contracts are approved"],
  },
  contracts: {
    title: "Contracts",
    phase: "Phase 4 to 5",
    body: "Machine-checkable agreements: endpoints, payloads, types and enums.",
    points: ["Versioned contracts with producers and consumers", "Acknowledgments before dependent code", "Breaking changes flag affected work", "hivelink check catches drift"],
  },
  integration: {
    title: "Integration",
    phase: "Phase 6",
    body: "Test combinations of teammates' branches before anyone merges.",
    points: ["Disposable integration workspaces", "Textual conflicts vs interface mismatches", "Exact tested commits and logs", "Your branches are never modified"],
  },
};

export function LockedTab({ tab }: { tab: string }) {
  const t = LOCKED[tab]!;
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
      <Card className="overflow-hidden p-8 md:p-12">
        <div aria-hidden className="pointer-events-none absolute -right-20 -top-20 size-80 rounded-full bg-violet/10 blur-3xl" />
        <div className="relative max-w-[560px]">
          <div className="flex items-center gap-2">
            <Badge tone="violet"><Lock className="size-3" /> Coming in {t.phase}</Badge>
            <Badge tone="ghost">not built yet</Badge>
          </div>
          <h1 className="mt-5 text-[34px] font-semibold tracking-[-0.04em]">{t.title}</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{t.body}</p>
          <ul className="mt-6 grid gap-2.5">
            {t.points.map((p) => (
              <li key={p} className="flex items-center gap-3 text-[14px] text-muted">
                <span className="size-2 rotate-45 rounded-[2px] bg-honey/60" /> {p}
              </li>
            ))}
          </ul>
          <p className="mt-8 text-[12.5px] text-faint">Nothing on this tab is simulated. It stays empty until the feature exists.</p>
        </div>
      </Card>
    </motion.div>
  );
}
