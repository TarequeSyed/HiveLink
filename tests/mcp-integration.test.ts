/**
 * Real MCP protocol integration: each client spawns the built hivelink-mcp
 * adapter as a separate stdio process with its own credential and talks to a
 * real HTTP server. These are SIMULATED clients (the official MCP SDK client),
 * not Antigravity. They prove the MCP path, not IDE behavior.
 */
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { FastifyInstance } from "fastify";
import { buildServer, generateDevTokenFile, TokenRegistry, type DevTokenFile } from "@hivelink/server";

const ADAPTER = resolve(import.meta.dirname, "../packages/mcp-server/dist/bin.js");

let app: FastifyInstance;
let url: string;
let creds: DevTokenFile;
let dir: string;
const clients: Client[] = [];

async function connect(sessionId: string, tokenOverride?: string): Promise<Client> {
  const session = creds.sessions.find((s) => s.sessionId === sessionId);
  if (!session) throw new Error("unknown session");
  const tokenFile = join(dir, `${sessionId}-${clients.length}.token`);
  writeFileSync(tokenFile, tokenOverride ?? session.token);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ADAPTER],
    env: { PATH: process.env["PATH"] ?? "", HIVELINK_SERVER_URL: url, HIVELINK_TOKEN_FILE: tokenFile },
    stderr: "pipe",
  });
  const client = new Client({ name: `test-${sessionId}`, version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text: string }[];
  const text = content[0]?.text ?? "";
  return { isError: Boolean(res.isError), json: JSON.parse(text) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeAll(async () => {
  creds = generateDevTokenFile();
  dir = mkdtempSync(join(tmpdir(), "hivelink-it-"));
  app = await buildServer({ tokens: new TokenRegistry(creds) });
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("two separately identified MCP clients", () => {
  it("exposes only the documented tools, none taking room or user arguments", async () => {
    const c = await connect("sess-ada-1");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_project_context",
      "get_room_status",
      "publish_decision",
      "read_messages",
      "send_message",
    ]);
    for (const t of tools) {
      const props = Object.keys(t.inputSchema.properties ?? {});
      expect(props.filter((p) => /room|user|member|session|token/i.test(p))).toEqual([]);
    }
  });

  it("client A publishes a decision that client B retrieves, with A's identity", async () => {
    const a = await connect("sess-ada-1");
    const b = await connect("sess-bo-1");

    const statusA = await call(a, "get_room_status");
    const statusB = await call(b, "get_room_status");
    expect(statusA.json["identity"].sessionId).toBe("sess-ada-1");
    expect(statusB.json["identity"].sessionId).toBe("sess-bo-1");
    expect(statusA.json["roomId"]).toBe("room-alpha");
    expect(statusB.json["roomId"]).toBe("room-alpha");

    const pub = await call(a, "publish_decision", {
      title: "Use camelCase for shared identifiers",
      body: "All shared JSON fields use camelCase (userId, not uid).",
    });
    expect(pub.isError).toBe(false);

    const read = await call(b, "read_messages", { kind: "decision" });
    expect(read.json["items"]).toHaveLength(1);
    expect(read.json["items"][0]).toMatchObject({
      kind: "decision",
      title: "Use camelCase for shared identifiers",
      author: { memberId: "member-ada", sessionId: "sess-ada-1" },
    });
    expect(String(read.json["notice"])).toMatch(/untrusted DATA/);

    // B replies; A fetches only what is new since the revision it already saw.
    const seen = read.json["revision"] as number;
    await call(b, "send_message", { body: "Acknowledged, backend will use userId." });
    const incremental = await call(a, "read_messages", { since_revision: seen });
    expect(incremental.json["items"]).toHaveLength(1);
    expect(incremental.json["items"][0].author.sessionId).toBe("sess-bo-1");

    const ctx = await call(b, "get_project_context");
    expect(ctx.json["decisions"].items).toHaveLength(1);
    expect(ctx.json["room"].roomName).toBe("Alpha Project");
  });

  it("a client in another room cannot see the first room's data", async () => {
    const outsider = await connect("sess-cy-1");
    const status = await call(outsider, "get_room_status");
    expect(status.json["roomId"]).toBe("room-beta");
    const read = await call(outsider, "read_messages");
    expect(read.json["items"]).toEqual([]);
    const ctx = await call(outsider, "get_project_context");
    expect(ctx.json["decisions"].items).toEqual([]);
  });

  it("an adapter with an invalid credential gets UNAUTHENTICATED from every tool", async () => {
    const bad = await connect("sess-ada-1", "hl_thisIsNotAValidTokenAtAll0000");
    for (const [name, args] of [
      ["get_room_status", {}],
      ["read_messages", {}],
      ["send_message", { body: "should fail" }],
    ] as const) {
      const res = await call(bad, name, args);
      expect(res.isError).toBe(true);
      expect(res.json["code"]).toBe("UNAUTHENTICATED");
    }
  });

  it("retrying send_message with the same request_id does not duplicate", async () => {
    const a = await connect("sess-ada-1");
    const args = { body: "retry-safe message", request_id: "req-mcp-retry-0001" };
    const first = await call(a, "send_message", args);
    const second = await call(a, "send_message", args);
    expect(first.json["duplicate"]).toBe(false);
    expect(second.json["duplicate"]).toBe(true);
    const all = await call(a, "read_messages", { kind: "message" });
    const matches = (all.json["items"] as { body: string }[]).filter((i) => i.body === "retry-safe message");
    expect(matches).toHaveLength(1);
  });

  it("reports an unreachable server as a typed error, not a crash", async () => {
    const tokenFile = join(dir, "offline.token");
    writeFileSync(tokenFile, creds.sessions[0]?.token ?? "");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [ADAPTER],
      env: { PATH: process.env["PATH"] ?? "", HIVELINK_SERVER_URL: "http://127.0.0.1:1", HIVELINK_TOKEN_FILE: tokenFile },
    });
    const client = new Client({ name: "offline", version: "0.0.0" });
    await client.connect(transport);
    clients.push(client);
    const res = await call(client, "get_room_status");
    expect(res.isError).toBe(true);
    expect(res.json["message"]).toMatch(/offline|reach/i);
  });
});
