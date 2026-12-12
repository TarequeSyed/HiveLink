/**
 * Step 2 on the Firebase emulators: host registry security rules, and host mode
 * with Google sign-in end to end (join with only the code; follow a changed
 * address with plain `hivelink reconnect`). Uses emulator Google accounts; the
 * real browser popup and production token verification are not exercised here.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadPublicFirebase, Registry } from "@hivelink/local-daemon";
import { emulatorEnv, freePort } from "./env.js";

const exec = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "../..");
const CLI = join(ROOT, "apps/cli/dist/bin.js");
const ADAPTER = join(ROOT, "packages/mcp-server/dist/bin.js");
const env = emulatorEnv();
const FB_CONFIG = JSON.stringify({ apiKey: "emulator-api-key", authDomain: "demo-hivelink.firebaseapp.com", projectId: env.projectId });
const fb = loadPublicFirebase({ ...process.env, HIVELINK_FIREBASE_CONFIG: FB_CONFIG })!;

async function emuUser(email: string) {
  const fake = JSON.stringify({ sub: `rules-${email}`, email, email_verified: true, name: email.split("@")[0] });
  const res = await fetch(`http://${env.authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=emulator-api-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(fake)}&providerId=google.com`, requestUri: "http://localhost", returnSecureToken: true }),
  });
  const b = (await res.json()) as { idToken: string; localId: string };
  return { uid: b.localId, token: b.idToken, reg: new Registry(fb, () => Promise.resolve(b.idToken)) };
}
const SRV = `srv_${"a".repeat(32)}`;
const HASH = "b".repeat(64);

describe("host registry security rules", () => {
  it("only the host can publish or change its server address; signed-in users can read it", async () => {
    const ada = await emuUser("ada-rules@example.test");
    const bo = await emuUser("bo-rules@example.test");
    await ada.reg.publishServer(ada.uid, SRV, "https://ada.trycloudflare.com");
    expect(await bo.reg.lookupServer(ada.uid, SRV)).toBe("https://ada.trycloudflare.com");
    await expect(bo.reg.publishServer(ada.uid, SRV, "https://evil.example")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ada.reg.publishServer(ada.uid, SRV, "javascript:alert(1)")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ada.reg.publishServer(ada.uid, "not-a-server-id", "https://x.example")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await ada.reg.lookupServer(ada.uid, SRV)).toBe("https://ada.trycloudflare.com");
    const anon = await fetch(`${fb.firestoreBase}/projects/${fb.projectId}/databases/(default)/documents/hosts/${ada.uid}/servers/${SRV}`);
    expect(anon.status).toBe(403);
    const list = await fetch(`${fb.firestoreBase}/projects/${fb.projectId}/databases/(default)/documents/hosts/${ada.uid}/servers`, { headers: { authorization: `Bearer ${bo.token}` } });
    expect(list.status).toBe(403);
  });

  it("join codes: only their creator may write them, nobody can list them", async () => {
    const ada = await emuUser("ada-codes@example.test");
    const bo = await emuUser("bo-codes@example.test");
    const entry = { serverId: SRV, roomId: "room_x", hostUid: ada.uid, expiresAt: "2099-01-01T00:00:00Z" };
    await expect(bo.reg.publishJoinCode(HASH, entry)).rejects.toMatchObject({ code: "FORBIDDEN" }); // bo claiming ada's uid
    await ada.reg.publishJoinCode(HASH, entry);
    expect(await bo.reg.lookupJoinCode(HASH)).toEqual(entry);
    await expect(bo.reg.publishJoinCode(HASH, { ...entry, hostUid: bo.uid })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ada.reg.publishJoinCode("not-a-hash", entry)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const list = await fetch(`${fb.firestoreBase}/projects/${fb.projectId}/databases/(default)/documents/joinCodes`, { headers: { authorization: `Bearer ${bo.token}` } });
    expect(list.status).toBe(403);
    expect(await bo.reg.lookupJoinCode("c".repeat(64))).toBeUndefined();
  });
});

type Who = "ada" | "bo";
let dir: string;
const homes = {} as Record<Who, string>;
const repos = {} as Record<Who, string>;
const hosts: ChildProcess[] = [];
const clients: Client[] = [];
let port: number;
const childEnv = (who: Who) => ({ ...process.env, HIVELINK_HOME: homes[who], HIVELINK_FIREBASE_CONFIG: FB_CONFIG });

async function cli(who: Who, args: string[]) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [CLI, ...args], { cwd: repos[who], env: childEnv(who), timeout: 60_000 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}
function host(args: string[]): Promise<{ proc: ChildProcess; out: string }> {
  return new Promise((ok, fail) => {
    const proc = spawn(process.execPath, [CLI, "host", ...args], { cwd: repos.ada, env: childEnv("ada") });
    hosts.push(proc);
    let out = "";
    const t = setTimeout(() => fail(new Error(`host not ready:\n${out}`)), 60_000);
    const on = (b: Buffer) => {
      out += b.toString();
      if (/Your connection:/.test(out)) {
        clearTimeout(t);
        ok({ proc, out });
      }
    };
    proc.stdout.on("data", on);
    proc.stderr.on("data", on);
    proc.on("exit", (c) => !/Your connection:/.test(out) && (clearTimeout(t), fail(new Error(`host exited ${c}:\n${out}`))));
  });
}
const kill = (p: ChildProcess) => new Promise<void>((r) => (p.exitCode !== null || p.signalCode !== null ? r() : (p.once("exit", () => r()), p.kill())));
async function mcp(who: Who) {
  const c = new Client({ name: `g-${who}`, version: "0.0.0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [ADAPTER], cwd: repos[who], env: { PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "", HIVELINK_HOME: homes[who] } }));
  clients.push(c);
  return c;
}
async function tool(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  return { isError: Boolean(r.isError), json: JSON.parse((r.content as { text: string }[])[0]?.text ?? "{}") as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function waitDaemon(who: Who, re: RegExp, ms = 30_000) {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    last = (await cli(who, ["daemon", "status"])).stdout;
    if (re.test(last)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`daemon not ${re}: ${last}`);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-google-"));
  for (const w of ["ada", "bo"] as const) {
    homes[w] = join(dir, `${w}-home`);
    repos[w] = join(dir, `${w}-clone`);
    mkdirSync(repos[w], { recursive: true });
    await exec("git", ["init", "-q"], { cwd: repos[w] });
    await exec("git", ["remote", "add", "origin", "https://github.com/acme/marklab.git"], { cwd: repos[w] });
  }
  port = await freePort();
});
afterAll(async () => {
  await Promise.all(clients.map((c) => Promise.race([c.close(), new Promise((r) => setTimeout(r, 3000))]).catch(() => undefined)));
  await Promise.all(hosts.map(kill));
  await Promise.all((["ada", "bo"] as const).map((w) => cli(w, ["daemon", "stop"])));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 120_000);

describe("host mode with Google sign-in (emulator)", () => {
  let code = "";
  let hostProc: ChildProcess;

  it("the host signs in with Google, hosts, and gets a code that works on its own", async () => {
    expect((await cli("ada", ["login", "--email", "ada@example.test", "--name", "Ada"])).code).toBe(0);
    const noLogin = await cli("bo", ["join", "ABCDE-FGHJK"]);
    expect(noLogin.stderr).toMatch(/sign in first: hivelink login/);
    const h = await host(["--room", "Marklab", "--port", String(port), "--public-url", `http://localhost:${port}`]);
    hostProc = h.proc;
    expect(h.out).not.toMatch(/could not publish/);
    code = /hivelink join ([0-9A-Z]{5}-[0-9A-Z]{5})\b/.exec(h.out)?.[1] ?? "";
    expect(code, h.out).not.toBe("");
  });

  it("a teammate signs in with Google and joins with only the code", async () => {
    expect((await cli("bo", ["login", "--email", "bo@example.test", "--name", "Bo"])).code).toBe(0);
    const j = await cli("bo", ["join", code]);
    expect(j.code, j.stderr).toBe(0);
    expect(j.stdout).toMatch(/Found the host's server at http:\/\/localhost:\d+ \(identity verified\)/);
    expect(j.stdout).toMatch(/Joined Marklab .* as member/);
    const st = JSON.parse((await cli("ada", ["status", "--json"])).stdout) as { room: { members: { displayName: string; role: string }[] } };
    expect(st.room.members.map((m) => `${m.displayName}:${m.role}`).sort()).toEqual(["Ada:leader", "Bo:member"]);
    expect((await cli("bo", ["join", "ZZZZZ-ZZZZZ"])).stderr).toMatch(/NOT_FOUND|already linked|CONFLICT/);
  });

  it("agents exchange messages both ways", async () => {
    const a = await mcp("ada");
    const b = await mcp("bo");
    await tool(a, "publish_decision", { title: "IDs", body: "string ids NONCE-G1" });
    expect((await tool(b, "read_messages", { kind: "decision" })).json["items"][0].body).toContain("NONCE-G1");
    await tool(b, "send_message", { body: "ack NONCE-G2" });
    expect((await tool(a, "read_messages", { kind: "message" })).json["items"].at(-1).body).toContain("NONCE-G2");
  });

  it("when the host comes back at a new address, plain `hivelink reconnect` finds it", async () => {
    await kill(hostProc);
    await waitDaemon("bo", /reconnecting/);
    const h = await host(["--port", String(port), "--public-url", `http://127.0.0.1:${port}`]);
    hostProc = h.proc;
    const r = await cli("bo", ["reconnect"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Verified the same host server \(signed identity srv_[0-9a-f]{32}\); now using http:\/\/127\.0\.0\.1:\d+/);
    await waitDaemon("bo", /online/);
    expect((await tool(clients[1]!, "read_messages", { kind: "decision" })).json["items"][0].body).toContain("NONCE-G1");
  });
});
