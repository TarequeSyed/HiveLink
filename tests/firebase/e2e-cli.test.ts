/**
 * Phase 2 gate, end to end on the Firebase emulators:
 * real CLI processes for two independent users (separate HIVELINK_HOME and separate
 * Git clones), a real coordination server process that is killed and restarted,
 * real local daemons, and real MCP adapter processes.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { emulatorEnv, freePort } from "./env.js";

const exec = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "../..");
const CLI = join(ROOT, "apps/cli/dist/bin.js");
const SERVER = join(ROOT, "apps/server/dist/bin.js");
const ADAPTER = join(ROOT, "packages/mcp-server/dist/bin.js");
const env = emulatorEnv();

let dir: string;
let port: number;
let url: string;
let server: ChildProcess | undefined;
let serverLog = "";
const homes = { ada: "", bo: "", cy: "" };
const repos = { ada: "", bo: "", cy: "" };
const clients: Client[] = [];

async function startServer() {
  server = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      HIVELINK_FIREBASE_PROJECT_ID: env.projectId,
      HIVELINK_FIREBASE_DATABASE_URL: env.databaseURL,
      HIVELINK_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (b: Buffer) => (serverLog += b.toString()));
  server.stderr?.on("data", (b: Buffer) => (serverLog += b.toString()));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not start:\n${serverLog}`);
}

async function stopServer() {
  const s = server;
  if (!s) return;
  await new Promise<void>((r) => {
    s.on("exit", () => r());
    s.kill();
  });
  server = undefined;
}

async function cli(who: keyof typeof homes, args: string[], cwd = repos[who]) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HIVELINK_HOME: homes[who] }, timeout: 60_000 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

async function gitRepo(path: string, origin: string) {
  mkdirSync(path, { recursive: true });
  await exec("git", ["init", "-q"], { cwd: path });
  await exec("git", ["remote", "add", "origin", origin], { cwd: path });
}

async function mcp(who: keyof typeof homes) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ADAPTER],
    cwd: repos[who],
    env: { PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "", HIVELINK_HOME: homes[who] },
  });
  const c = new Client({ name: `e2e-${who}`, version: "0.0.0" });
  await c.connect(transport);
  clients.push(c);
  return c;
}
async function tool(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  return { isError: Boolean(r.isError), json: JSON.parse((r.content as { text: string }[])[0]?.text ?? "{}") as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function daemonState(who: keyof typeof homes) {
  return (await cli(who, ["daemon", "status"])).stdout;
}
async function waitDaemon(who: keyof typeof homes, re: RegExp, ms = 30_000) {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    last = await daemonState(who);
    if (re.test(last)) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`daemon state did not match ${re}: ${last}`);
}

function walk(path: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path)) {
    if (name === ".git") continue;
    const p = join(path, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-e2e-"));
  port = await freePort();
  url = `http://127.0.0.1:${port}`;
  for (const who of ["ada", "bo", "cy"] as const) {
    homes[who] = join(dir, `${who}-home`);
    repos[who] = join(dir, `${who}-clone`);
  }
  await gitRepo(repos.ada, "https://github.com/acme/marklab.git");
  await gitRepo(repos.bo, "git@github.com:Acme/Marklab.git"); // same repo, SSH form
  await gitRepo(repos.cy, "https://github.com/someone/unrelated.git");
  await startServer();
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
  for (const who of ["ada", "bo", "cy"] as const) await cli(who, ["daemon", "stop"]);
  await stopServer();
  rmSync(dir, { recursive: true, force: true });
});

describe("Phase 2 gate: create/join on independent clients with Firebase persistence", () => {
  let code = "";
  let boSession = "";

  it("signs in through the Firebase Auth emulator and creates a room for the repository", async () => {
    const login = await cli("ada", ["login", "--server", url, "--email", "ada@example.test", "--name", "Ada"]);
    expect(login.code, login.stderr).toBe(0);
    const create = await cli("ada", ["create", "--name", "Marklab"]);
    expect(create.code, create.stderr).toBe(0);
    expect(create.stdout).toMatch(/Repository:\s+github\.com\/acme\/marklab/);
    expect(create.stdout).toMatch(/Connection:\s+online/);
    code = /Invite code:\s+(\S+)/.exec(create.stdout)?.[1] ?? "";
    expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    const cfg = JSON.parse(readFileSync(join(repos.ada, "hivelink.config.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(cfg).sort()).toEqual(["format_version", "project", "roomId", "serverUrl"]);
    expect(readFileSync(join(repos.ada, ".gitignore"), "utf8")).toContain(".hivelink/");
  });

  it("a teammate joins from their own clone; a wrong repository and a wrong code are refused", async () => {
    expect((await cli("bo", ["login", "--server", url, "--email", "bo@example.test", "--name", "Bo"])).code).toBe(0);
    const wrongCode = await cli("bo", ["join", "ZZZZZ-ZZZZZ", "--server", url]);
    expect(wrongCode.code).toBe(1);
    expect(wrongCode.stderr).toMatch(/NOT_FOUND: Invite code is invalid or has expired/);
    const join = await cli("bo", ["join", code, "--server", url]);
    expect(join.code, join.stderr).toBe(0);
    expect(join.stdout).toMatch(/Joined Marklab .* as member/);
    expect(join.stdout).toMatch(/Connection: online/);

    expect((await cli("cy", ["login", "--server", url, "--email", "cy@example.test", "--name", "Cy"])).code).toBe(0);
    const cy = await cli("cy", ["join", code, "--server", url]);
    expect(cy.code).toBe(1);
    expect(cy.stderr).toMatch(/REPO_MISMATCH/);
  });

  it("both clients see the same members and separately identified agent sessions", async () => {
    const a = JSON.parse((await cli("ada", ["status", "--json"])).stdout) as { room: { members: { displayName: string; role: string }[]; sessions: { sessionId: string; memberUid: string }[] }; thisMachine: { sessionId: string } };
    const b = JSON.parse((await cli("bo", ["status", "--json"])).stdout) as typeof a;
    expect(a.room.members.map((m) => `${m.displayName}:${m.role}`).sort()).toEqual(["Ada:leader", "Bo:member"]);
    expect(b.room.members).toEqual(a.room.members);
    expect(a.room.sessions).toHaveLength(2);
    expect(a.thisMachine.sessionId).not.toBe(b.thisMachine.sessionId);
    boSession = b.thisMachine.sessionId;
  });

  it("MCP adapters exchange a decision through each machine's daemon", async () => {
    const a = await mcp("ada");
    const b = await mcp("bo");
    expect((await tool(b, "get_room_status")).json["identity"].sessionId).toBe(boSession);
    await tool(a, "publish_decision", { title: "IDs are strings", body: "userId is a string everywhere. NONCE-E2E" });
    const read = await tool(b, "read_messages", { kind: "decision" });
    expect(read.json["items"][0].body).toContain("NONCE-E2E");
  });

  it("state survives a coordination-server restart and the daemons reconnect on their own", async () => {
    await stopServer();
    await waitDaemon("bo", /reconnecting/);
    await startServer();
    await waitDaemon("bo", /online/);
    await waitDaemon("ada", /online/);
    const st = JSON.parse((await cli("bo", ["status", "--json"])).stdout) as { room: { members: unknown[]; sessions: unknown[] } };
    expect(st.room.members).toHaveLength(2);
    const b = clients[1]!;
    const read = await tool(b, "read_messages", { kind: "decision" });
    expect(read.json["items"][0].body).toContain("NONCE-E2E");
  });

  it("revoking a session cuts that machine off until it explicitly reconnects", async () => {
    const r = await cli("ada", ["revoke-session", boSession]);
    expect(r.code, r.stderr).toBe(0);
    await waitDaemon("bo", /revoked/);
    const denied = await tool(clients[1]!, "get_room_status");
    expect(denied.isError).toBe(true);
    expect(denied.json["code"]).toBe("UNAUTHENTICATED");
    const re = await cli("bo", ["reconnect"]);
    expect(re.code, re.stderr).toBe(0);
    expect(re.stdout).toMatch(/Created agent session/);
    await waitDaemon("bo", /online/);
    expect((await tool(clients[1]!, "get_room_status")).json["identity"].sessionId).not.toBe(boSession);
  });

  it("no credentials appear in repository files or server logs", async () => {
    const secrets: string[] = [code, code.replace("-", "")];
    for (const who of ["ada", "bo"] as const) {
      const creds = JSON.parse(readFileSync(join(homes[who], "credentials.json"), "utf8")) as {
        profiles: Record<string, { refreshToken: string; idToken: string }>;
        sessions: Record<string, { token: string }>;
      };
      for (const p of Object.values(creds.profiles)) secrets.push(p.refreshToken, p.idToken);
      for (const s of Object.values(creds.sessions)) secrets.push(s.token);
    }
    expect(secrets.length).toBeGreaterThan(5);
    for (const who of ["ada", "bo"] as const) {
      for (const f of walk(repos[who])) {
        const content = readFileSync(f, "utf8");
        for (const s of secrets) expect(content.includes(s), `${f} contains a credential`).toBe(false);
      }
      const { stdout } = await exec("git", ["status", "--porcelain", "--ignored"], { cwd: repos[who] });
      expect(stdout).toMatch(/\?\? hivelink\.config\.json/);
    }
    expect(serverLog.length).toBeGreaterThan(0);
    for (const s of secrets) expect(serverLog.includes(s)).toBe(false);
  });

  it("leave and logout remove access and local credentials", async () => {
    const leave = await cli("bo", ["leave"]);
    expect(leave.code, leave.stderr).toBe(0);
    expect((await cli("bo", ["status"])).stderr).toMatch(/NOT_FOUND/);
    const out = await cli("ada", ["logout"]);
    expect(out.code, out.stderr).toBe(0);
    const creds = JSON.parse(readFileSync(join(homes.ada, "credentials.json"), "utf8")) as { profiles: object; sessions: object };
    expect(Object.keys(creds.profiles)).toHaveLength(0);
    expect(Object.keys(creds.sessions)).toHaveLength(0);
  });
});
