"use client";

import { motion } from "motion/react";
import { AlertTriangle, Check, CloudOff, GitBranch, GitMerge, Minus, ShieldCheck, Terminal, X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow, type ApiError, type FindingKind, type IntegrationRecord, type Planning } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { HexAvatar } from "./bits";
import { Empty } from "./memory";

const STATUS: Record<IntegrationRecord["status"], { label: string; tone: "honey" | "danger" | "violet" | "muted"; icon: React.ReactNode }> = {
  pass: { label: "Fits together", tone: "honey", icon: <Check /> },
  fail: { label: "Merges, but breaks", tone: "danger", icon: <AlertTriangle /> },
  conflict: { label: "Textual conflict", tone: "violet", icon: <GitMerge /> },
  error: { label: "Could not run", tone: "muted", icon: <CloudOff /> },
};

const KIND: Record<FindingKind, { label: string; tone: "danger" | "violet" | "muted"; hint: string }> = {
  textual_conflict: { label: "Textual conflict", tone: "violet", hint: "Git cannot merge these edits. Resolve in a branch." },
  integration_type_error: { label: "Interface mismatch", tone: "danger", hint: "Each branch is fine alone; together they do not fit." },
  branch_type_error: { label: "Branch broken alone", tone: "danger", hint: "This branch already fails on its own." },
  contract_violation: { label: "Contract violation", tone: "danger", hint: "The merged code contradicts an approved contract." },
  command_failed: { label: "Build or tests failed", tone: "danger", hint: "A command run with consent failed on the merged code." },
  unreachable_ref: { label: "Commit not available", tone: "muted", hint: "Not in the runner's clone: push and fetch it first." },
  cleanup_failed: { label: "Cleanup failed", tone: "muted", hint: "The disposable worktree was left behind." },
};

export function IntegrationTab({ plan, error }: { plan: Planning | undefined; error?: ApiError | undefined }) {
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);
  if (!plan) {
    if (error) return <Empty icon={<AlertTriangle />} title={error.status === 404 ? "The HiveLink background service on this computer is out of date" : "Couldn't load integration status"} body={error.status === 404 ? "Restart it: hivelink daemon stop, then hivelink daemon start, then run hivelink dashboard again." : error.message} />;
    return <div className="grid gap-4" aria-busy><Skeleton className="h-28 rounded-2xl" /><Skeleton className="h-64 rounded-2xl" /></div>;
  }
  const runs = [...(plan.integrations ?? [])].reverse();
  const branches = [...(plan.branches ?? [])].reverse();
  const taskTitle = (id?: string) => (id ? plan.tasks.find((t) => t.id === id)?.title : undefined);

  return (
    <div className="grid gap-5">
      <p className="text-[13px] text-muted">
        Integration runs merge selected commits in a throwaway copy on the runner&apos;s computer (<code className="font-mono text-[12px] text-ink-2">hivelink integrate</code>), then check that the result type-checks, matches the contracts and, with consent, builds and passes tests. Nothing is pushed or merged for real.
      </p>

      <Card>
        <CardHeader icon={<GitBranch />} title="Branches" subtitle="What each teammate is working on, as reported by hivelink branch report or report_validation_result." />
        <CardBody>
          {branches.length === 0 ? (
            <Empty icon={<GitBranch />} title="No branches reported yet" body="Run hivelink branch report --task TASK-n in a checkout, or ask your agent to call report_validation_result." />
          ) : (
            <div className="hl-scroll overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-[13px]">
                <thead className="text-[11px] uppercase tracking-[0.1em] text-faint">
                  <tr>
                    <th className="pb-2 font-medium">Branch</th>
                    <th className="pb-2 font-medium">Task</th>
                    <th className="pb-2 font-medium">Commit</th>
                    <th className="pb-2 font-medium">Shared</th>
                    <th className="pb-2 font-medium">Validations</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => (
                    <tr key={`${b.by.memberId}-${b.branch}`} className="border-t border-line align-top">
                      <td className="py-2.5 pr-3">
                        <span className="flex items-center gap-2"><HexAvatar name={b.by.displayName} seed={b.by.memberId} size={20} /><span><span className="font-mono text-[12.5px] text-ink">{b.branch}</span><span className="block text-[11px] text-faint">{b.by.displayName}{b.component ? ` · ${b.component}` : ""} · {relativeTime(b.at, now)}</span></span></span>
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">{b.taskId ? <><span className="font-mono text-[12px] text-honey-2">{b.taskId}</span> <span className="text-faint">{taskTitle(b.taskId)}</span></> : <span className="text-faint">-</span>}</td>
                      <td className="py-2.5 pr-3 font-mono text-[12px] text-ink-2">{b.commit.slice(0, 7)}</td>
                      <td className="py-2.5 pr-3">{b.pushed ? <Badge tone="honey">pushed</Badge> : <Badge tone="ghost">not pushed</Badge>}</td>
                      <td className="py-2.5">
                        {b.validations.length === 0 ? <span className="text-faint">none reported</span> : (
                          <span className="flex flex-wrap gap-1">{b.validations.map((v) => <Badge key={v.kind} tone={v.status === "pass" ? "honey" : "danger"} title={v.summary}>{v.kind} {v.status}</Badge>)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader icon={<GitMerge />} title="Integration runs" subtitle="Latest first. Exact commits are recorded, so a result always says what was actually tested." />
        <CardBody className="grid gap-3">
          {runs.length === 0 ? (
            <Empty icon={<GitMerge />} title="No integration runs yet" body="Run: hivelink integrate --base main --task TASK-1 --task TASK-2. Results appear here for the whole team." />
          ) : (
            runs.map((r) => {
              const s = STATUS[r.status];
              const expanded = open === r.runId;
              return (
                <motion.article key={r.runId} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={cn("rounded-xl border bg-bg/40 p-4", r.status === "pass" ? "border-honey/30" : r.status === "fail" ? "border-danger/40" : "border-line")}>
                  <button onClick={() => setOpen(expanded ? null : r.runId)} aria-expanded={expanded} className="flex w-full flex-wrap items-center gap-2 text-left">
                    <Badge tone={s.tone} className="[&_svg]:size-3">{s.icon}{s.label}</Badge>
                    <span className="text-[13.5px] font-medium text-ink">{r.summary}</span>
                    <span className="ml-auto text-[11.5px] text-faint">{r.by.displayName} · {relativeTime(r.at, now)}</span>
                  </button>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 font-mono text-[11.5px]">
                    <span className="rounded-md border border-line-2 px-1.5 py-0.5 text-ink-2">{r.base.ref}@{r.base.sha.slice(0, 7)}</span>
                    {r.branches.map((b) => (
                      <span key={b.ref} className="inline-flex items-center gap-1"><span className="text-faint">+</span><span className={cn("rounded-md border px-1.5 py-0.5", b.sha ? "border-violet/30 text-violet" : "border-dashed border-line-2 text-faint")}>{b.ref}@{b.sha ? b.sha.slice(0, 7) : "missing"}{b.taskId ? ` (${b.taskId})` : ""}</span></span>
                    ))}
                    {r.mergedSha && <span className="inline-flex items-center gap-1"><span className="text-faint">=</span><span className="rounded-md border border-honey/30 px-1.5 py-0.5 text-honey-2">{r.mergedSha.slice(0, 7)}</span></span>}
                  </div>
                  {r.findings.length > 0 && (
                    <ul className="mt-3 grid gap-2">
                      {r.findings.map((f, i) => (
                        <li key={i} className="rounded-lg border border-line bg-raise/40 p-2.5">
                          <p className="flex flex-wrap items-center gap-2 text-[12.5px]"><Badge tone={KIND[f.kind].tone}>{KIND[f.kind].label}</Badge>{f.branch && <span className="font-mono text-[11.5px] text-violet">{f.branch}</span>}<span className="text-[11.5px] text-faint">{KIND[f.kind].hint}</span></p>
                          <p className="mt-1.5 whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-ink-2">{f.message}</p>
                          {f.files?.length ? <p className="mt-1 text-[11.5px] text-muted">files: {f.files.join(", ")}</p> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {expanded && (
                    <ol className="mt-3 grid gap-1 border-t border-line pt-3">
                      {r.steps.map((st) => (
                        <li key={st.name} className="flex items-start gap-2 text-[12.5px]">
                          <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded [&_svg]:size-3", st.status === "pass" ? "text-honey" : st.status === "skipped" ? "text-faint" : "text-danger")}>{st.status === "pass" ? <Check /> : st.status === "skipped" ? <Minus /> : <X />}</span>
                          <span className="min-w-0 flex-1"><span className="text-ink-2">{st.name.startsWith("run:") ? <><Terminal className="mr-1 inline size-3" />{st.name}</> : st.name}</span>{st.detail && <span className="block text-[11.5px] text-faint">{st.detail}</span>}</span>
                          <span className="font-mono text-[11px] text-faint">{(st.ms / 1000).toFixed(1)}s</span>
                        </li>
                      ))}
                      {r.userTreeUnchanged !== undefined && (
                        <li className={cn("mt-1 flex items-center gap-1.5 text-[11.5px]", r.userTreeUnchanged ? "text-faint" : "text-danger")}>
                          <ShieldCheck className={cn("size-3.5", r.userTreeUnchanged ? "text-honey" : "text-danger")} />
                          {r.userTreeUnchanged ? "The runner's branches and working tree were compared before and after: unchanged." : "The runner's branches or working tree changed during the run. Please report this."}
                        </li>
                      )}
                    </ol>
                  )}
                </motion.article>
              );
            })
          )}
        </CardBody>
      </Card>
    </div>
  );
}
