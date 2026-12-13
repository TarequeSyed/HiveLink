/**
 * Real MCP protocol integration through the local daemons. Each client spawns the
 * built hivelink-mcp adapter as a separate stdio process, started in its own
 * workspace with its own HIVELINK_HOME (simulating two machines). These are
 * SIMULATED clients (official MCP SDK), not Antigravity.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CredentialStore, Daemon, writeProjectConfig } from "@hivelink/local-daemon";
import { harness, twoPersonRoom, waitFor, type Harness } from "./helpers.js";

const ADAPTER = resolve(import.meta.dirname, "../packages/mcp-server/dist/bin.js");
let h: Harness;
let dir: string;
const daemons: Daemon[] = [];
const clients: Client[] = [];
let ids: Awaited<ReturnType<typeof twoPersonRoom>>;
const ws: Record<string, string> = {};
const homes: Record<string, string> = {};

async function connect(who: "ada" | "bo", cwd = ws[who]!, home = homes[who]!): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ADAPTER],
    cwd,
    env: { PATH: process.env["PATH"] ?? "", HIVELINK_HOME: home, SystemRoot: process.env["SystemRoot"] ?? "" },
    stderr: "pipe",
  });
  const client = new Client({ name: `test-${who}`, version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text: string }[])[0]?.text ?? "";
  return { isError: Boolean(res.isError), json: JSON.parse(text) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-mcp-"));
  h = await harness({}, true);
  ids = await twoPersonRoom(h);
  for (const who of ["ada", "bo"] as const) {
    homes[who] = join(dir, `${who}-home`);
    ws[who] = join(dir, `${who}-ws`);
    mkdirSync(ws[who], { recursive: true });
    writeProjectConfig(ws[who], { format_version: 1, serverUrl: h.url!, roomId: ids.roomId, project: "Marklab" });
    const s = ids[who];
    new CredentialStore(homes[who]).setSession({ serverUrl: h.url!, roomId: ids.roomId, roomName: "Marklab", sessionId: s.sessionId, token: s.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
    const d = new Daemon({ home: homes[who], port: 0 });
    daemons.push(d);
    await d.start();
    await waitFor(() => d.status()[0]?.state === "online");
  }
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  for (const d of daemons) await d.stop();
  await h.app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP clients through local daemons", () => {
  it("exposes only the documented tools, none taking room or identity arguments", async () => {
    const c = await connect("ada");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_decisions",
      "get_project_context",
      "get_room_status",
      "publish_decision",
      "read_messages",
      "report_agent_status",
      "send_message",
      "update_project_brief",
    ]);
    for (const t of tools) {
      expect(Object.keys(t.inputSchema.properties ?? {}).filter((p) => /room|user|member|session|token|workspace/i.test(p))).toEqual([]);
    }
  });

  it("derives identity from the workspace's machine session and exchanges messages both ways", async () => {
    const a = await connect("ada");
    const b = await connect("bo");
    expect((await call(a, "get_room_status")).json["identity"].sessionId).toBe(ids.ada.sessionId);
    expect((await call(b, "get_room_status")).json["identity"].sessionId).toBe(ids.bo.sessionId);
    await call(a, "publish_decision", { title: "IDs are strings", body: "userId is a string everywhere." });
    const read = await call(b, "read_messages", { kind: "decision" });
    expect(read.json["items"][0]).toMatchObject({ title: "IDs are strings", author: { sessionId: ids.ada.sessionId } });
    expect(String(read.json["notice"])).toMatch(/untrusted DATA/);
    await call(b, "send_message", { body: "Backend will use string userId." });
    const back = await call(a, "read_messages", { kind: "message" });
    expect(back.json["items"].at(-1).author.sessionId).toBe(ids.bo.sessionId);
    // Structured memory through MCP: brief, context, update with a stale base version.
    expect((await call(a, "update_project_brief", { text: "Marking app", base_version: 0 })).json["brief"].version).toBe(1);
    const ctx = await call(b, "get_project_context");
    expect(ctx.json["brief"].text).toBe("Marking app");
    expect(ctx.json["decisions"][0]).toMatchObject({ id: "DEC-001", version: 1, title: "IDs are strings" });
    expect((await call(b, "publish_decision", { title: "IDs are strings", summary: "UUID strings", decision_id: "DEC-001", base_version: 1 })).json["decision"].version).toBe(2);
    const stale = await call(a, "publish_decision", { title: "IDs are strings", summary: "late edit", decision_id: "DEC-001", base_version: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.json).toMatchObject({ code: "STALE_REVISION", currentVersion: 2 });
    expect((await call(a, "get_decisions", { decision_id: "DEC-001" })).json["versions"]).toHaveLength(2);
    const st = await call(b, "report_agent_status", { status: "implementing users API" });
    expect(st.isError).toBe(false);
  });

  it("returns a typed, actionable error outside a HiveLink project and when the daemon is down", async () => {
    const outside = await connect("ada", dir);
    const r1 = await call(outside, "get_room_status");
    expect(r1.isError).toBe(true);
    expect(r1.json["code"]).toBe("NOT_FOUND");
    const noDaemon = await connect("ada", ws["ada"], join(dir, "empty-home"));
    const r2 = await call(noDaemon, "get_room_status");
    expect(r2.json).toMatchObject({ code: "OFFLINE" });
    expect(String(r2.json["message"])).toMatch(/hivelink daemon start/);
  });
});
