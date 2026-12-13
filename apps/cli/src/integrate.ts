import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { branchInfo, integrationReportOp, runIntegration, type BranchInput, type IntegrationResult } from "@hivelink/checker";
import { HiveLinkError, type PlanningView } from "@hivelink/protocol";
import { ensureGitignored, gitTopLevel, type CredentialStore } from "@hivelink/local-daemon";
import { loadContracts } from "./check.js";

export interface IntegrateCliOptions {
  base: string;
  task?: string[];
  run?: string[];
  allowRun?: boolean;
  timeout?: string;
  keep?: boolean;
  json?: boolean;
  report?: boolean;
}

const EXIT = { pass: 0, fail: 1, conflict: 1, error: 2 } as const;

/** Runs a disposable integration of the selected branches and/or tasks. Returns the exit code. */
export async function integrateCommand(cwd: string, creds: CredentialStore, refs: string[], o: IntegrateCliOptions, print: (s: string) => void): Promise<number> {
  const repo = await gitTopLevel(cwd);
  if (!repo) throw new HiveLinkError("NOT_FOUND", "Not inside a Git repository.");
  if (o.run?.length && !o.allowRun) {
    throw new HiveLinkError("INVALID_INPUT", "--run executes the repository's own code (with your user's permissions, not in a sandbox). Add --allow-run to consent, and only do this for code you trust.");
  }
  ensureGitignored(repo);
  const loaded = await loadContracts(repo, creds, {}).catch(() => undefined);
  const view: PlanningView | undefined = loaded?.client ? await loaded.client.planning().catch(() => undefined) : undefined;

  const branches: BranchInput[] = refs.map((ref) => ({ ref }));
  for (const taskId of o.task ?? []) {
    if (!view) throw new HiveLinkError("OFFLINE", `Cannot look up ${taskId}: the room is unreachable. Name the branch instead.`);
    const rec = [...view.branches].reverse().find((b) => b.taskId === taskId);
    if (!rec) throw new HiveLinkError("NOT_FOUND", `No branch has been reported for ${taskId}. Ask its owner to run: hivelink branch report --task ${taskId}`);
    branches.push({ ref: rec.branch, sha: rec.commit, taskId });
    if (!rec.pushed) print(`note: ${rec.by.displayName} reported ${rec.branch} as not pushed; it can only be integrated if that commit is in this clone.`);
  }
  if (!branches.length) throw new HiveLinkError("INVALID_INPUT", "Name at least one branch (or --task TASK-n) to integrate.");

  const r = await runIntegration({
    repo,
    base: o.base,
    branches,
    contracts: loaded?.contracts,
    ...(o.run?.length ? { commands: o.run } : {}),
    allowRun: Boolean(o.allowRun),
    commandTimeoutMs: Number(o.timeout ?? 600) * 1000,
    keep: Boolean(o.keep),
    ...(o.json ? {} : { log: (l: string) => print(l) }),
  });

  let reported = false;
  if (o.report !== false && loaded?.client) {
    reported = await loaded.client
      .planningOp({ requestId: `int-${randomUUID()}`, op: integrationReportOp(r) })
      .then(() => true)
      .catch(() => false);
  }
  if (o.json) print(JSON.stringify({ ...r, reported }, null, 2));
  else print(formatIntegration(r, reported));
  return EXIT[r.status];
}

export function formatIntegration(r: IntegrationResult, reported: boolean): string {
  const lines = [
    "",
    `Integration ${r.runId}: ${r.status.toUpperCase()}, ${r.summary}`,
    `  base     ${r.base.ref} @ ${r.base.sha.slice(0, 12) || "?"}`,
    ...r.branches.map((b) => `  branch   ${b.ref} @ ${b.sha.slice(0, 12) || "not available"}${b.taskId ? ` (${b.taskId})` : ""}`),
    ...(r.mergedSha ? [`  merged   ${r.mergedSha.slice(0, 12)} (only in the disposable worktree; no branch was changed)`] : []),
    "",
    ...r.steps.map((s) => `  ${s.status === "pass" ? "ok  " : s.status === "skipped" ? "skip" : s.status === "fail" ? "FAIL" : "ERR "} ${s.name}${s.detail ? `: ${s.detail}` : ""} (${(s.ms / 1000).toFixed(1)} s)`),
  ];
  const label: Record<string, string> = {
    textual_conflict: "TEXTUAL CONFLICT",
    integration_type_error: "INTERFACE MISMATCH (only when combined)",
    branch_type_error: "BRANCH ERROR (already broken alone)",
    contract_violation: "CONTRACT VIOLATION",
    command_failed: "COMMAND FAILED",
    unreachable_ref: "NOT AVAILABLE",
    cleanup_failed: "CLEANUP FAILED",
  };
  for (const f of r.findings) {
    lines.push("", `${label[f.kind] ?? f.kind}${f.branch ? ` [${f.branch}]` : ""}`, `  ${f.message.replace(/\n/g, "\n  ")}`);
    if (f.files?.length) lines.push(`  files: ${f.files.join(", ")}`);
  }
  lines.push("", `Your working tree and branches: ${r.userTreeUnchanged ? "unchanged (verified)" : "CHANGED - please report this"}.`, `Full log: ${r.reportFile}`, reported ? "Result shared with the room." : "Result not shared with the room (offline or --no-report).");
  return lines.join("\n");
}

/** Reports this checkout's branch (and an optional validation result) to the room. */
export async function branchReport(cwd: string, creds: CredentialStore, o: { task?: string; component?: string; validation?: { kind: string; status: string; summary: string } }) {
  const repo = await gitTopLevel(cwd);
  if (!repo) throw new HiveLinkError("NOT_FOUND", "Not inside a Git repository.");
  const info = await branchInfo(repo);
  if (!info) throw new HiveLinkError("NOT_FOUND", "This repository has no commits yet.");
  const loaded = await loadContracts(repo, creds, {}).catch((e: unknown) => {
    throw new HiveLinkError("OFFLINE", e instanceof Error ? e.message : String(e));
  });
  if (!loaded.client) throw new HiveLinkError("OFFLINE", `Cannot reach the room (${loaded.liveError ?? "unknown"}).`);
  await loaded.client.planningOp({
    requestId: `branch-${randomUUID()}`,
    op: {
      op: "branch.report",
      branch: info.branch,
      commit: info.commit,
      pushed: info.pushed,
      ...(o.task ? { taskId: o.task } : {}),
      ...(o.component ? { component: o.component } : {}),
      ...(o.validation ? { validation: o.validation as never } : {}),
    },
  });
  return info;
}

const WORKFLOW = `# HiveLink contract and type check (generated by: hivelink ci init).
# Read-only: it needs no secrets, never pushes, and changes no settings.
# To make it block merges, add it as a required status check in the repository's
# branch protection settings (the repository owner decides this; HiveLink never changes them).
name: HiveLink check
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  hivelink:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install dependencies
        run: if [ -f package-lock.json ]; then npm ci --ignore-scripts; fi
      - name: Type check
        run: if [ -f tsconfig.json ]; then npx --no-install tsc --noEmit; fi
      # Until the HiveLink CLI is published (Phase 7), install it from a release tarball or a checkout:
      #   npm install -g ./hivelink-cli.tgz
      - name: Contracts (committed hivelink.contracts.json; no room access needed)
        run: hivelink check --offline --strict --no-report
`;

export function ciInit(cwd: string, force: boolean): string {
  const path = join(cwd, ".github", "workflows", "hivelink.yml");
  if (existsSync(path) && !force) throw new HiveLinkError("CONFLICT", `${path} already exists. Re-run with --force to replace it.`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, WORKFLOW);
  return path;
}
