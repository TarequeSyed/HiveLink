import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { HiveLinkClient, HiveLinkError, type ErrorCode } from "@hivelink/protocol";
import { DaemonInfoSchema, WORKSPACE_HEADER, type BindingStatus, type DaemonInfo } from "./daemon.js";
import { homeFiles, readJson } from "./files.js";

export function readDaemonInfo(home: string): DaemonInfo | undefined {
  const p = DaemonInfoSchema.safeParse(readJson(homeFiles(home).daemon));
  return p.success && p.data.port > 0 ? p.data : undefined;
}

async function localCall(info: DaemonInfo, method: "GET" | "POST", path: string, timeoutMs = 3000, body: unknown = {}): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${info.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${info.token}`, ...(method === "POST" ? { "content-type": "application/json" } : {}) },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const e = (await res.json().catch(() => ({}))) as { code?: ErrorCode; message?: string };
    throw new HiveLinkError(e.code ?? "INTERNAL", e.message ?? `daemon HTTP ${res.status}`);
  }
  return res.json();
}

export async function daemonHealthy(home: string): Promise<DaemonInfo | undefined> {
  const info = readDaemonInfo(home);
  if (!info) return undefined;
  try {
    await localCall(info, "GET", "/local/health", 1500);
    return info;
  } catch {
    return undefined;
  }
}

/**
 * Starts the daemon as a detached background process if it is not running.
 * `cliEntry` is the path of the hivelink CLI script that implements `daemon run`.
 */
export async function ensureDaemon(home: string, cliEntry: string): Promise<DaemonInfo> {
  const running = await daemonHealthy(home);
  if (running) {
    await localCall(running, "POST", "/local/reload").catch(() => undefined);
    return running;
  }
  // First run on a new computer: ~/.hivelink does not exist yet (found by testing the npm package).
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const out = openSync(homeFiles(home).log, "a");
  const child = spawn(process.execPath, [cliEntry, "daemon", "run"], {
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, HIVELINK_HOME: home },
    windowsHide: true,
  });
  child.unref();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    const info = await daemonHealthy(home);
    if (info) return info;
  }
  throw new HiveLinkError("INTERNAL", `Daemon did not start. See ${homeFiles(home).log}`);
}

export async function stopDaemon(home: string): Promise<boolean> {
  const info = await daemonHealthy(home);
  if (!info) return false;
  await localCall(info, "POST", "/local/shutdown").catch(() => undefined);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    if (!(await daemonHealthy(home))) return true;
  }
  // It did not exit in time (seen live: a hung shutdown). End that process so a fresh one can start.
  try {
    process.kill(info.pid);
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (!(await daemonHealthy(home))) return true;
  }
  return false;
}

export async function daemonStatus(home: string): Promise<{ running: false } | { running: true; pid: number; port: number; bindings: BindingStatus[] }> {
  const info = await daemonHealthy(home);
  if (!info) return { running: false };
  const body = (await localCall(info, "GET", "/local/status")) as { pid: number; bindings: BindingStatus[] };
  return { running: true, pid: body.pid, port: info.port, bindings: body.bindings };
}

export async function reloadDaemon(home: string): Promise<void> {
  const info = await daemonHealthy(home);
  if (info) await localCall(info, "POST", "/local/reload").catch(() => undefined);
}

/** Tells the daemon about a project folder so memory.hive is written there (and, on the host, the public URL). */
export async function registerWorkspace(home: string, workspace: string, publicUrl?: string): Promise<void> {
  const info = await daemonHealthy(home);
  if (info) await localCall(info, "POST", "/local/register", 5000, { workspace, ...(publicUrl ? { publicUrl } : {}) }).catch(() => undefined);
}

export async function syncWorkspace(
  home: string,
  workspace: string,
): Promise<{ connection: string; memoryRevision: number | null; lastSync: string | null; decisions: number; files: string[] }> {
  const info = await daemonHealthy(home);
  if (!info) throw new HiveLinkError("OFFLINE", "The HiveLink daemon is not running. Run: hivelink daemon start");
  return (await localCall(info, "POST", "/local/sync", 20_000, { workspace })) as never;
}

export async function openDashboard(home: string, port?: number): Promise<{ url: string; loginUrl: string }> {
  const info = await daemonHealthy(home);
  if (!info) throw new HiveLinkError("OFFLINE", "The HiveLink daemon is not running. Run: hivelink daemon start");
  return (await localCall(info, "POST", "/local/dashboard", 15_000, port === undefined ? {} : { port })) as never;
}

/** A HiveLinkClient that talks to the local daemon on behalf of a workspace. */
export function daemonClientFor(info: DaemonInfo, workspace: string): HiveLinkClient {
  return new HiveLinkClient({ serverUrl: `http://127.0.0.1:${info.port}`, token: info.token, headers: { [WORKSPACE_HEADER]: workspace } });
}
