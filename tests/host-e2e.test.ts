/**
 * Host mode end to end with real processes: `hivelink host` (server inside the
 * host's CLI process), teammates joining with the printed link from separate
 * HIVELINK_HOMEs and clones, MCP adapters through their daemons, a killed and
 * restarted host, a changed public address, and an impostor server.
 * `--public-url http://localhost:<port>` stands in for a tunnel URL; real
 * cloudflared/ngrok are not exercised here.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { freePort } from "./firebase/env.js";

const exec = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "apps/cli/dist/bin.js");
const ADAPTER = join(ROOT, "packages/mcp-server/dist/bin.js");

type Who = "ada" | "bo" | "eve";
let dir: string;
const homes = {} as Record<Who, string>;
const repos = {} as Record<Who, string>;
const hosts: ChildProcess[] = [];
const clients: Client[] = [];
let port: number;

async function cli(who: Who, args: string[]) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [CLI, ...args], { cwd: repos[who], env: { ...process.env, HIVELINK_HOME: homes[who] }, timeout: 60_000 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

/** Starts `hivelink host` and resolves with its output once it has printed the join command. */
function host(who: Who, args: string[]): Promise<{ proc: ChildProcess; out: string }> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn(process.execPath, [CLI, "host", "--auth", "invite", ...args], { cwd: repos[who], env: { ...process.env, HIVELINK_HOME: homes[who] } });
    hosts.push(proc);
    let out = "";
    const timer = setTimeout(() => reject(new Error(`host did not become ready:\n${out}`)), 45_000);
    const onData = (b: Buffer) => {
      out += b.toString();
      if (/Your connection:/.test(out)) {
        clearTimeout(timer);
        resolvePromise({ proc, out });
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("exit", (c) => {
      clearTimeout(timer);
      if (!/Your connection:/.test(out)) reject(new Error(`host exited ${c}:\n${out}`));
    });
  });
}
// A killed process has signalCode set and exitCode null, so check both before waiting for "exit".
const kill = (p: ChildProcess) => new Promise<void>((r) => (p.exitCode !== null || p.signalCode !== null ? r() : (p.once("exit", () => r()), p.kill())));
const linkFrom = (out: string) => /hivelink join "([^"]+)"/.exec(out)?.[1] ?? "";

async function gitRepo(path: string, origin: string) {
  mkdirSync(path, { recursive: true });
  await exec("git", ["init", "-q"], { cwd: path });
  await exec("git", ["remote", "add", "origin", origin], { cwd: path });
}
async function mcp(who: Who) {
  const c = new Client({ name: `host-e2e-${who}`, version: "0.0.0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [ADAPTER], cwd: repos[who], env: { PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "", HIVELINK_HOME: homes[who] } }));
  clients.push(c);
  return c;
}
async function tool(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  return { isError: Boolean(r.isError), json: JSON.parse((r.content as { text: string }[])[0]?.text ?? "{}") as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function waitDaemon(who: Who, re: RegExp, ms = 30_000) {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    last = (await cli(who, ["daemon", "status"])).stdout;
    if (re.test(last)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`daemon did not reach ${re}: ${last}`);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-host-e2e-"));
  for (const w of ["ada", "bo", "eve"] as const) {
    homes[w] = join(dir, `${w}-home`);
    repos[w] = join(dir, `${w}-clone`);
  }
  await gitRepo(repos.ada, "https://github.com/acme/marklab.git");
  await gitRepo(repos.bo, "git@github.com:acme/marklab.git");
  await gitRepo(repos.eve, "https://github.com/acme/marklab.git");
  port = await freePort();
});

afterAll(async () => {
  const t0 = Date.now();
  const step = (n: string) => console.log(`[cleanup] ${n} at ${Date.now() - t0} ms`);
  await Promise.all(clients.map((c) => Promise.race([c.close(), new Promise((r) => setTimeout(r, 3000))]).catch(() => undefined)));
  step("mcp clients closed");
  await Promise.all(hosts.map(kill));
  step("hosts killed");
  await Promise.all((["ada", "bo", "eve"] as const).map((w) => cli(w, ["daemon", "stop"])));
  step("daemons stopped");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 120_000);

describe("host mode, end to end", () => {
  let link = "";
  let hostProc: ChildProcess;

  it("the host starts a room on their laptop and gets a join link", async () => {
    const h = await host("ada", ["--room", "Marklab", "--name", "Ada", "--port", String(port), "--public-url", `http://localhost:${port}`]);
    hostProc = h.proc;
    expect(h.out).toMatch(/Hosting:\s+Marklab/);
    expect(h.out).toMatch(/Public URL:\s+http:\/\/localhost:\d+ \(reachable\)/);
    expect(h.out).toMatch(/Your connection: online/);
    link = linkFrom(h.out);
    expect(link).toMatch(new RegExp(`^http://localhost:${port}/join#[0-9A-Z]{5}-[0-9A-Z]{5}$`));
    expect(readFileSync(join(repos.ada, ".gitignore"), "utf8")).toMatch(/hivelink\.config\.json/);
  });

  it("a teammate joins with only the link and gets their own account and identity", async () => {
    const j = await cli("bo", ["join", link, "--name", "Bo"]);
    expect(j.code, j.stderr).toBe(0);
    expect(j.stdout).toMatch(/Created your account on the host's server as Bo/);
    expect(j.stdout).toMatch(/Joined Marklab .* as member/);
    expect(j.stdout).toMatch(/Connection: online/);
    const st = JSON.parse((await cli("ada", ["status", "--json"])).stdout) as { room: { members: { displayName: string; role: string }[] } };
    expect(st.room.members.map((m) => `${m.displayName}:${m.role}`).sort()).toEqual(["Ada:leader", "Bo:member"]);
  });

  it("the agents exchange messages both ways through the host", async () => {
    const a = await mcp("ada");
    const b = await mcp("bo");
    await tool(a, "publish_decision", { title: "IDs are strings", body: "userId is a string. NONCE-HOST-1" });
    expect((await tool(b, "read_messages", { kind: "decision" })).json["items"][0].body).toContain("NONCE-HOST-1");
    await tool(b, "send_message", { body: "Backend uses string userId. NONCE-HOST-2" });
    expect((await tool(a, "read_messages", { kind: "message" })).json["items"].at(-1).body).toContain("NONCE-HOST-2");
  });

  it("the host's laptop restarts: data survives and the teammate reconnects by itself", async () => {
    await kill(hostProc);
    await waitDaemon("bo", /reconnecting/);
    const h = await host("ada", ["--name", "Ada", "--port", String(port), "--public-url", `http://localhost:${port}`]);
    hostProc = h.proc;
    expect(h.out).toMatch(/Hosting:\s+Marklab/);
    await waitDaemon("bo", /online/);
    expect((await tool(clients[1]!, "read_messages", { kind: "decision" })).json["items"][0].body).toContain("NONCE-HOST-1");
  });

  it("when the public address changes, the teammate moves over after a server identity check", async () => {
    const newUrl = `http://127.0.0.1:${port}`;
    const r = await cli("bo", ["reconnect", "--server", `${newUrl}/join#ZZZZZ-ZZZZZ`]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Verified the same host server/);
    expect(JSON.parse(readFileSync(join(repos.bo, "hivelink.config.json"), "utf8")).serverUrl).toBe(newUrl);
    await waitDaemon("bo", /online/);
    expect((await tool(clients[1]!, "get_room_status")).isError).toBe(false);
  });

  it("refuses to send credentials to a different server at a new address", async () => {
    const otherPort = await freePort();
    await host("eve", ["--room", "Impostor", "--name", "Eve", "--port", String(otherPort)]);
    const before = readFileSync(join(repos.bo, "hivelink.config.json"), "utf8");
    const logPath = join(homes.eve, "host", "server.log");
    const logBefore = readFileSync(logPath, "utf8").length;
    const r = await cli("bo", ["reconnect", "--server", `http://127.0.0.1:${otherPort}`]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not the same HiveLink server/);
    expect(readFileSync(join(repos.bo, "hivelink.config.json"), "utf8")).toBe(before);
    // Only what the impostor received during Bo's attempt: the public identity challenge, nothing authenticated.
    const eveLog = readFileSync(logPath, "utf8").slice(logBefore);
    const urls = [...eveLog.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]!.split("?")[0]);
    expect(urls).toContain("/v1/identity");
    expect(urls.every((u) => u === "/v1/identity" || u === "/v1/config")).toBe(true);
    const boCreds = JSON.parse(readFileSync(join(homes.bo, "credentials.json"), "utf8")) as { profiles: Record<string, { accountToken?: string }>; sessions: Record<string, { token: string }> };
    for (const s of [...Object.values(boCreds.profiles).map((p) => p.accountToken ?? ""), ...Object.values(boCreds.sessions).map((s) => s.token)]) {
      expect(eveLog).not.toContain(s);
    }
    expect(eveLog).not.toMatch(/"url":"\/v1\/(room|items|rooms\/)/); // no authenticated call reached the impostor
  });

  it("the teammate can leave and rejoin with a fresh invite", async () => {
    expect((await cli("bo", ["leave"])).code).toBe(0);
    const inv = await cli("ada", ["invite"]);
    const code = /Invite code:\s+(\S+)/.exec(inv.stdout)?.[1] ?? "";
    const again = await cli("bo", ["join", code]);
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/Joined Marklab/);
    expect(again.stdout).not.toMatch(/Created your account/);
  });
});
