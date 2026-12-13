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
import { bearer, harness, twoPersonRoom, user, waitFor, type Harness } from "./helpers.js";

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
      "acknowledge_contract",
      "claim_task",
      "create_task",
      "get_approved_contracts",
      "get_decisions",
      "get_integration_status",
      "get_project_context",
      "get_room_status",
      "handoff_task",
      "list_ready_tasks",
      "propose_amendment",
      "propose_architecture",
      "propose_contract",
      "publish_decision",
      "read_messages",
      "report_agent_status",
      "report_progress",
      "report_validation_result",
      "reserve_resource",
      "review_contract",
      "review_proposal",
      "send_message",
      "submit_task",
      "update_project_brief",
      "validate_implementation",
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

  it("demo: two agents negotiate a User contract, the leader approves it, and they claim non-overlapping tasks", async () => {
    const a = await connect("ada"); // frontend agent on Ada's machine
    const b = await connect("bo"); // backend agent on Bo's machine
    const leaderOp = (op: Record<string, unknown>, requestId: string) =>
      h.app.inject({ method: "POST", url: `/v1/rooms/${ids.roomId}/planning/ops`, headers: user("ada", "ADA"), payload: { requestId, op } });

    // Backend proposes the contract; frontend objects to a field; backend amends it.
    const userV1 = { type: "object", properties: { id: { type: "number" }, name: { type: "string" } }, required: ["id", "name"] };
    const p = await call(b, "propose_contract", { name: "User", kind: "type", summary: "User returned by the API", spec: userV1, producers: ["api"], consumers: ["web"] });
    expect(p.json["result"].contract.id).toBe("CON-001");
    expect((await call(a, "review_contract", { contract_id: "CON-001", version: 1, verdict: "object", comment: "Use string ids; our router keys are strings." })).isError).toBe(false);
    const userV2 = { ...userV1, properties: { ...userV1.properties, id: { type: "string" } } };
    const am = await call(b, "propose_amendment", { contract_id: "CON-001", base_version: 1, summary: "string ids, per review", spec: userV2 });
    expect(am.json["result"].version).toBe(2);
    expect((await call(a, "acknowledge_contract", { contract_id: "CON-001", version: 2, component: "web" })).isError).toBe(false);

    // Tasks that depend on the contract are not ready until it is approved.
    await call(b, "create_task", { title: "Users API", component: "api", scope: ["src/api"], required_contracts: ["CON-001@2"] });
    await call(a, "create_task", { title: "Profile page", component: "web", scope: ["src/web"], required_contracts: ["CON-001@2"] });
    const before = await call(a, "list_ready_tasks", { include_not_ready: true });
    expect(before.json["tasks"].map((t: { missing: string[] }) => t.missing[0])).toEqual(["CON-001@2 is not approved (review)", "CON-001@2 is not approved (review)"]);

    // An agent cannot approve, even the leader's own agent.
    const agentApprove = await h.app.inject({ method: "POST", url: "/v1/planning/ops", headers: bearer(ids.ada.token), payload: { requestId: "req-agent-approve", op: { op: "contract.decide", contractId: "CON-001", version: 2, outcome: "approved", rationale: "x" } } });
    expect(agentApprove.statusCode).toBe(403);
    // The human leader approves (this is what the dashboard does).
    const ok = await leaderOp({ op: "contract.decide", contractId: "CON-001", version: 2, outcome: "approved", rationale: "Agreed by both teams" }, "req-leader-approve");
    expect(ok.statusCode).toBe(201);

    const approved = await call(a, "get_approved_contracts");
    expect(approved.json["contracts"][0].approved).toMatchObject({ ref: "CON-001@2", missingAcks: [] });
    const ready = await call(b, "list_ready_tasks");
    expect(ready.json["tasks"].map((t: { id: string }) => t.id)).toEqual(["TASK-001", "TASK-002"]);

    // Each claims its own task and reserves its own area; the other's area is refused.
    expect((await call(b, "claim_task", { task_id: "TASK-001" })).json["result"].task.status).toBe("claimed");
    expect((await call(a, "claim_task", { task_id: "TASK-002" })).json["result"].task.status).toBe("claimed");
    const steal = await call(a, "claim_task", { task_id: "TASK-001" });
    expect(steal.json).toMatchObject({ code: "CONFLICT" });
    expect((await call(b, "reserve_resource", { resource: "src/api", task_id: "TASK-001" })).isError).toBe(false);
    expect((await call(a, "reserve_resource", { resource: "src/web", task_id: "TASK-002" })).isError).toBe(false);
    expect((await call(a, "reserve_resource", { resource: "src/api/users.ts" })).json).toMatchObject({ code: "CONFLICT" });

    // Every step is in the room's audit history.
    const audit = await h.app.inject({ method: "GET", url: `/v1/rooms/${ids.roomId}/audit?limit=100`, headers: user("ada", "ADA") });
    const actions = audit.json<{ audit: { action: string }[] }>().audit.map((x) => x.action).filter((x) => x.startsWith("planning."));
    expect(actions).toEqual([
      "planning.contract.propose",
      "planning.contract.review",
      "planning.contract.amend",
      "planning.contract.ack",
      "planning.task.create",
      "planning.task.create",
      "planning.contract.decide",
      "planning.task.claim",
      "planning.task.claim",
      "planning.resource.reserve",
      "planning.resource.reserve",
    ]);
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
