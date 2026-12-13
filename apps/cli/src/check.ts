import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { checkReportOp, EXIT, formatReport, fromPlanning, generateTypes, LOCK_FILE, lockText, readLock, runCheck, TYPES_FILE, writeFileAtomic, type CheckReport, type ContractSet } from "@hivelink/checker";
import { HiveLinkClient, HiveLinkError, type ProjectConfig } from "@hivelink/protocol";
import { findProjectConfig, type CredentialStore } from "@hivelink/local-daemon";

/** The check could not run at all (exit code 2), as opposed to finding violations (exit code 1). */
export class CannotCheckError extends Error {}

export interface LoadedContracts {
  root: string;
  config: ProjectConfig | undefined;
  contracts: ContractSet;
  lock: ContractSet | undefined;
  liveError: string | undefined;
  client: HiveLinkClient | undefined;
}

/** Live contracts from the room when reachable; otherwise the committed lock, marked as such. */
export async function loadContracts(cwd: string, creds: CredentialStore, opts: { offline?: boolean }): Promise<LoadedContracts> {
  const project = findProjectConfig(cwd);
  const root = project?.root ?? resolve(cwd);
  let lock: ContractSet | undefined;
  try {
    lock = readLock(root);
  } catch (e) {
    throw new CannotCheckError(e instanceof Error ? e.message : String(e));
  }
  let liveError: string | undefined;
  if (!opts.offline) {
    if (!project) liveError = "not inside a HiveLink project (no hivelink.config.json)";
    else {
      const cred = creds.session(project.config.serverUrl, project.config.roomId);
      if (!cred) liveError = "this computer has no session for the room (run hivelink join or hivelink reconnect)";
      else if (cred.revoked) liveError = "this computer's session was revoked (run hivelink reconnect)";
      else {
        const client = new HiveLinkClient({ serverUrl: cred.serverUrl, token: cred.token, timeoutMs: 8000 });
        try {
          const view = await client.planning();
          return { root, config: project.config, contracts: fromPlanning(view, project.config.roomId), lock, liveError: undefined, client };
        } catch (e) {
          liveError = e instanceof HiveLinkError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
        }
      }
    }
  }
  if (lock) return { root, config: project?.config, contracts: lock, lock, liveError: opts.offline ? undefined : liveError, client: undefined };
  throw new CannotCheckError(
    opts.offline
      ? `--offline needs a committed ${LOCK_FILE}. Run hivelink contracts pull while connected and commit it.`
      : `No approved contracts to check against: the room is unreachable (${liveError ?? "unknown"}) and there is no ${LOCK_FILE}.`,
  );
}

/** Posts the result to the room so teammates and the dashboard see it (best effort). */
export async function reportToRoom(client: HiveLinkClient, report: CheckReport, root: string, component?: string): Promise<boolean> {
  const op = checkReportOp(report, root, component);
  if (!op) return false;
  await client.planningOp({ requestId: `check-${randomUUID()}`, op });
  return true;
}

export interface CheckCliOptions {
  json?: boolean;
  offline?: boolean;
  strict?: boolean;
  report?: boolean;
  component?: string;
  verbose?: boolean;
  hook?: boolean;
}

/** Runs the check and prints it. Returns the exit code (0 pass, 1 violations, 2 could not check). */
export async function checkCommand(cwd: string, creds: CredentialStore, o: CheckCliOptions, print: (s: string) => void, printErr: (s: string) => void): Promise<number> {
  let loaded: LoadedContracts;
  try {
    loaded = await loadContracts(cwd, creds, { offline: Boolean(o.offline) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (o.json) print(JSON.stringify({ ok: false, exitCode: EXIT.cannotCheck, error: msg }, null, 2));
    else printErr(`hivelink check: cannot check: ${msg}`);
    return EXIT.cannotCheck;
  }
  let report: CheckReport;
  try {
    report = runCheck({ root: loaded.root, contracts: loaded.contracts, lock: loaded.contracts.source.kind === "live" ? loaded.lock : undefined, liveError: loaded.liveError, strict: Boolean(o.strict) });
  } catch (e) {
    printErr(`hivelink check: cannot check: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT.cannotCheck;
  }
  if (o.json) print(JSON.stringify(report, null, 2));
  else {
    print(formatReport(report, { verbose: Boolean(o.verbose) }));
    if (o.hook && !report.ok) print("\nCommit blocked by HiveLink. Fix the issues above, or bypass once with: git commit --no-verify (CI still checks).");
  }
  if (o.report !== false && !o.hook && loaded.client) {
    await reportToRoom(loaded.client, report, loaded.root, o.component).catch((e: unknown) => printErr(`note: could not post the result to the room (${e instanceof Error ? e.message : String(e)})`));
  }
  return report.exitCode;
}

/** Writes hivelink.contracts.json and hivelink.contracts.ts from the room's approved contracts. */
export async function pullContracts(cwd: string, creds: CredentialStore): Promise<{ root: string; lockPath: string; typesPath: string; refs: string[]; changed: { added: string[]; updated: string[]; removed: string[] } }> {
  const loaded = await loadContracts(cwd, creds, {});
  if (loaded.contracts.source.kind !== "live") throw new HiveLinkError("OFFLINE", `Cannot reach the room (${loaded.liveError ?? "unknown"}). The existing ${LOCK_FILE} was left unchanged.`);
  const before = new Map((loaded.lock?.contracts ?? []).map((c) => [c.id, c.ref]));
  const after = new Map(loaded.contracts.contracts.map((c) => [c.id, c.ref]));
  const changed = {
    added: [...after].filter(([id]) => !before.has(id)).map(([, r]) => r),
    updated: [...after].filter(([id, r]) => before.has(id) && before.get(id) !== r).map(([id, r]) => `${before.get(id)} -> ${r}`),
    removed: [...before].filter(([id]) => !after.has(id)).map(([, r]) => r),
  };
  const lockPath = join(loaded.root, LOCK_FILE);
  const typesPath = join(loaded.root, TYPES_FILE);
  writeFileAtomic(lockPath, lockText(loaded.contracts));
  writeFileAtomic(typesPath, generateTypes(loaded.contracts));
  return { root: loaded.root, lockPath, typesPath, refs: loaded.contracts.contracts.map((c) => c.ref), changed };
}

// ---- git pre-commit hook -----------------------------------------------------------

const MARKER = "# hivelink-managed pre-commit hook";

function hooksDir(cwd: string): string {
  try {
    const p = execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return isAbsolute(p) ? p : resolve(cwd, p);
  } catch {
    throw new HiveLinkError("NOT_FOUND", "Not inside a Git repository.");
  }
}

/** Installs a pre-commit hook that runs `hivelink check --hook`. Never overwrites a foreign hook silently. */
export function installHook(cwd: string, cliEntry: string, force: boolean): { path: string; backup?: string } {
  const path = join(hooksDir(cwd), "pre-commit");
  let backup: string | undefined;
  if (existsSync(path) && !readFileSync(path, "utf8").includes(MARKER)) {
    if (!force) throw new HiveLinkError("CONFLICT", `${path} already exists and was not written by HiveLink. Re-run with --force to replace it (a backup is kept).`);
    backup = `${path}.hivelink-backup`;
    renameSync(path, backup);
  }
  const sh = (p: string) => `"${p.replace(/\\/g, "/").replace(/"/g, '\\"')}"`;
  writeFileSync(
    path,
    `#!/bin/sh\n${MARKER}. Checks staged work against the approved HiveLink contracts.\n# Bypass once with: git commit --no-verify. CI should still run: hivelink check --offline --strict\n${sh(process.execPath)} ${sh(cliEntry)} check --hook\n`,
  );
  try {
    chmodSync(path, 0o755);
  } catch {
    /* Windows: Git for Windows runs it through sh regardless */
  }
  return { path, ...(backup ? { backup } : {}) };
}

export function removeHook(cwd: string): { removed: boolean; restored: boolean } {
  const path = join(hooksDir(cwd), "pre-commit");
  if (!existsSync(path) || !readFileSync(path, "utf8").includes(MARKER)) return { removed: false, restored: false };
  rmSync(path);
  const backup = `${path}.hivelink-backup`;
  if (existsSync(backup)) {
    renameSync(backup, path);
    return { removed: true, restored: true };
  }
  return { removed: true, restored: false };
}
