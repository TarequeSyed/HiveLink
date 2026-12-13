import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateTypes } from "./codegen.js";
import { LOCK_FILE, sameContracts, TYPES_FILE, type ContractSet } from "./contracts.js";
import { EXIT, type Diagnostic } from "./diagnostics.js";
import { checkTypeScript, type Binding } from "./ts-check.js";

export interface CheckOptions {
  root: string;
  /** The contracts to check against (live from the room, or the committed lock). */
  contracts: ContractSet;
  /** The committed lock, when it exists and `contracts` came from the room. Used to detect a stale lock. */
  lock?: ContractSet | undefined;
  /** Why the live contracts were not used, when `contracts` is the lock because the room was unreachable. */
  liveError?: string | undefined;
  /** Fail on warnings, unverified checks and stale snapshots too. */
  strict?: boolean;
}

export interface CheckReport {
  ok: boolean;
  exitCode: number;
  source: ContractSet["source"] & { note?: string };
  contracts: { ref: string; name: string; kind: string; bindings: number; status: "pass" | "fail" | "unverified" }[];
  bindings: Binding[];
  filesScanned: number;
  diagnostics: Diagnostic[];
  summary: { errors: number; warnings: number; unverified: number; notes: number };
}

export function runCheck(opts: CheckOptions): CheckReport {
  const { root, contracts: set } = opts;
  const diagnostics: Diagnostic[] = [];

  // Snapshot freshness: say exactly what was checked against.
  if (opts.liveError) {
    diagnostics.push({
      severity: "unverified",
      code: "SNAPSHOT_STALE",
      contract: "snapshot",
      file: LOCK_FILE,
      message: `Checked against the committed ${LOCK_FILE} (revision ${set.source.revision}, fetched ${set.source.fetchedAt || "unknown"}) because the room was unreachable: ${opts.liveError}. Newer approvals would not be seen.`,
      remedy: "Reconnect (hivelink status) and run hivelink check again, or hivelink contracts pull.",
    });
  }
  if (set.source.kind === "live" && opts.lock && !sameContracts(set, opts.lock)) {
    diagnostics.push({
      severity: "warning",
      code: "LOCK_STALE",
      contract: "snapshot",
      file: LOCK_FILE,
      message: `${LOCK_FILE} differs from the room's approved contracts (lock revision ${opts.lock.source.revision}, room revision ${set.source.revision}). CI checks against the lock.`,
      remedy: "Run hivelink contracts pull and commit the updated files.",
    });
  }
  const typesPath = join(root, TYPES_FILE);
  if (existsSync(typesPath) && readFileSync(typesPath, "utf8").replace(/\r\n/g, "\n") !== generateTypes(set)) {
    diagnostics.push({ severity: "warning", code: "TYPES_OUTDATED", contract: "generated types", file: TYPES_FILE, message: `${TYPES_FILE} does not match the approved contracts.`, remedy: "Run hivelink contracts pull." });
  }
  if (set.contracts.length === 0) {
    diagnostics.push({ severity: "note", code: "NO_CONTRACTS", contract: "snapshot", message: "The room has no approved contracts yet, so there is nothing to check." });
  }

  const ts = checkTypeScript(root, set);
  diagnostics.push(...ts.diagnostics);

  // Bindings to any version count for the contract: code bound to an old version fails it.
  const ofContract = (c: { id: string }, ref: string) => ref.startsWith(`${c.id}@`);
  const contracts = set.contracts.map((c) => {
    const n = ts.bindings.filter((b) => ofContract(c, b.ref)).length;
    const failed = ts.diagnostics.some((d) => ofContract(c, d.contract) && d.severity === "error");
    const unverified = n === 0 || ts.diagnostics.some((d) => ofContract(c, d.contract) && d.severity === "unverified");
    return { ref: c.ref, name: c.name, kind: c.kind, bindings: n, status: failed ? ("fail" as const) : unverified ? ("unverified" as const) : ("pass" as const) };
  });
  for (const c of contracts.filter((x) => x.bindings === 0)) {
    diagnostics.push({
      severity: "note",
      code: "UNBOUND_CONTRACT",
      contract: c.ref,
      message: `No code in this repository is bound to ${c.ref} (${c.name}), so it was not checked here.`,
      remedy: `Add a comment // @hivelink ${c.ref} directly above the type, handler or route that implements or uses it (or import its type from ${TYPES_FILE}).`,
    });
  }

  const count = (s: Diagnostic["severity"]) => diagnostics.filter((d) => d.severity === s).length;
  const summary = { errors: count("error"), warnings: count("warning"), unverified: count("unverified"), notes: count("note") };
  const failed = summary.errors > 0 || (Boolean(opts.strict) && summary.warnings + summary.unverified > 0);
  const order = { error: 0, warning: 1, unverified: 2, note: 3 } as const;
  diagnostics.sort((a, b) => order[a.severity] - order[b.severity] || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
  return {
    ok: !failed,
    exitCode: failed ? EXIT.violations : EXIT.ok,
    source: { ...set.source },
    contracts,
    bindings: ts.bindings,
    filesScanned: ts.filesScanned,
    diagnostics,
    summary,
  };
}

/** The current commit of the checkout, if it is a Git repository. */
export function currentCommit(root: string): string | undefined {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/** The room operation that records this result (only contracts with bound code), or undefined if nothing was bound. */
export function checkReportOp(report: CheckReport, root: string, component?: string) {
  const results = report.contracts.filter((c) => c.bindings > 0).map((c) => {
    const id = c.ref.split("@")[0]!;
    const ds = report.diagnostics.filter((d) => d.contract.startsWith(`${id}@`));
    return { contract: c.ref, status: c.status, errors: ds.filter((d) => d.severity === "error").length, warnings: ds.filter((d) => d.severity === "warning").length };
  });
  if (!results.length) return undefined;
  const commit = currentCommit(root);
  const s = report.summary;
  return {
    op: "check.report" as const,
    ...(component ? { component } : {}),
    ...(commit ? { commit } : {}),
    summary: `${report.ok ? "pass" : "FAIL"}: ${s.errors} error(s), ${s.warnings} warning(s), ${s.unverified} unverified`,
    results,
  };
}

const ICON = { error: "x", warning: "!", unverified: "?", note: "i" } as const;

/** Human-readable report for the terminal and the git hook. */
export function formatReport(r: CheckReport, opts: { verbose?: boolean } = {}): string {
  const lines: string[] = [];
  lines.push(`HiveLink check: ${r.source.kind === "live" ? "live room contracts" : `committed ${LOCK_FILE}`} (revision ${r.source.revision}), ${r.contracts.length} approved contract(s), ${r.bindings.length} binding(s) in ${r.filesScanned} file(s).`);
  for (const d of r.diagnostics) {
    if (d.severity === "note" && !opts.verbose) continue;
    const at = d.file ? `${d.file}${d.line ? `:${d.line}${d.column ? `:${d.column}` : ""}` : ""}` : "";
    lines.push("");
    lines.push(`${ICON[d.severity]} ${d.severity.toUpperCase()} ${d.code} [${d.contract}]${at ? ` ${at}` : ""}`);
    lines.push(`  ${d.message}`);
    if (d.expected !== undefined || d.observed !== undefined) lines.push(`  expected: ${d.expected ?? "-"}   found: ${d.observed ?? "-"}`);
    if (d.producers?.length || d.consumers?.length) lines.push(`  producers: ${d.producers?.join(", ") || "none"}; consumers: ${d.consumers?.join(", ") || "none"}`);
    if (d.remedy) lines.push(`  fix: ${d.remedy}`);
  }
  const hidden = opts.verbose ? 0 : r.summary.notes;
  lines.push("");
  lines.push(`${r.ok ? "PASS" : "FAIL"}: ${r.summary.errors} error(s), ${r.summary.warnings} warning(s), ${r.summary.unverified} unverified${hidden ? `, ${hidden} note(s) (use --verbose)` : ""}.`);
  return lines.join("\n");
}
