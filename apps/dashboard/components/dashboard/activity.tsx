"use client";

import { AnimatePresence, motion } from "motion/react";
import { ScrollText } from "lucide-react";
import { useState } from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow, type Activity, type Overview } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ActivityItem } from "./activity-item";
import { Empty } from "./memory";

const GROUPS: Record<string, (t: string) => boolean> = {
  all: () => true,
  memory: (t) => t === "decision" || t === "memory.brief",
  messages: (t) => t === "message",
  people: (t) => t.startsWith("member.") || t.startsWith("session.") || t.startsWith("invite.") || t === "room.created",
};

export function ActivityTab({ activity, overview }: { activity: Activity | undefined; overview: Overview | undefined }) {
  const now = useNow(10_000);
  const [group, setGroup] = useState("all");
  if (!activity) return <Skeleton className="h-[480px] rounded-2xl" />;
  const nameOf = (uid: string) => overview?.room.members.find((m) => m.uid === uid)?.displayName ?? "someone";
  const events = activity.events.filter((e) => GROUPS[group]!(e.type));
  return (
    <Card>
      <CardHeader
        icon={<ScrollText />}
        title="Room activity"
        subtitle="Every change in the room, newest first, streamed live from the host."
        action={
          <div role="tablist" aria-label="Filter activity" className="flex rounded-xl border border-line-2 bg-bg/50 p-1">
            {Object.keys(GROUPS).map((g) => (
              <button key={g} role="tab" aria-selected={group === g} onClick={() => setGroup(g)} className={cn("relative rounded-lg px-3 py-1.5 text-[12.5px] font-medium capitalize transition-colors", group === g ? "text-[#1a1203]" : "text-muted hover:text-ink")}>
                {group === g && <motion.span layoutId="act-filter" className="absolute inset-0 rounded-lg bg-honey" transition={{ type: "spring", stiffness: 400, damping: 32 }} />}
                <span className="relative">{g}</span>
              </button>
            ))}
          </div>
        }
      />
      <CardBody>
        {events.length === 0 ? (
          <Empty icon={<ScrollText />} title="Quiet so far" body="Messages, decisions and people joining show up here the moment they happen." />
        ) : (
          <div className="relative">
            <span aria-hidden className="absolute bottom-4 left-4 top-2 w-px bg-gradient-to-b from-honey/40 via-line to-transparent" />
            <AnimatePresence initial={false}>
              {events.map((ev) => (
                <motion.div key={ev.revision} layout initial={{ opacity: 0, x: -8, filter: "blur(6px)" }} animate={{ opacity: 1, x: 0, filter: "blur(0px)" }} transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}>
                  <ActivityItem ev={ev} nameOf={nameOf} now={now} />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
