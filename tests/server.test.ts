import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer, generateDevTokenFile, TokenRegistry, type DevTokenFile } from "@hivelink/server";
import { redactSecrets } from "@hivelink/protocol";

let app: FastifyInstance;
let creds: DevTokenFile;
let logs: string[];

const tok = (sessionId: string): string => {
  const s = creds.sessions.find((x) => x.sessionId === sessionId);
  if (!s) throw new Error("no such session");
  return s.token;
};
const auth = (sessionId: string) => ({ authorization: `Bearer ${tok(sessionId)}` });

async function boot(extra: { rateLimitMax?: number } = {}) {
  creds = generateDevTokenFile();
  logs = [];
  app = await buildServer({
    tokens: new TokenRegistry(creds),
    logger: true,
    logStream: { write: (m) => void logs.push(m) },
    ...extra,
  });
  await app.ready();
}

beforeEach(async () => {
  await boot();
});
afterEach(async () => {
  await app.close();
});

const post = (session: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/v1/items", headers: auth(session), payload });

describe("authentication and room isolation", () => {
  it("rejects requests without a credential", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/room/status" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("rejects an unknown token and a malformed header", async () => {
    const bad = await app.inject({ method: "GET", url: "/v1/items", headers: { authorization: "Bearer hl_notarealtoken0000000000" } });
    expect(bad.statusCode).toBe(401);
    const malformed = await app.inject({ method: "GET", url: "/v1/items", headers: { authorization: "Basic abc" } });
    expect(malformed.statusCode).toBe(401);
  });

  it("derives room and identity from the credential only", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/room/status", headers: auth("sess-ada-1") });
    expect(res.json()).toMatchObject({
      roomId: "room-alpha",
      identity: { memberId: "member-ada", sessionId: "sess-ada-1" },
    });
  });

  it("does not let a caller choose another room or identity via body or query", async () => {
    const res = await post("sess-cy-1", {
      requestId: "req-spoof-0001",
      kind: "message",
      body: "hello",
      roomId: "room-alpha",
      author: { memberId: "member-ada" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().item.author.memberId).toBe("member-cy");
    const alpha = await app.inject({ method: "GET", url: "/v1/items?roomId=room-beta", headers: auth("sess-ada-1") });
    expect(alpha.json().items).toHaveLength(0);
  });

  it("never returns another room's items", async () => {
    await post("sess-ada-1", { requestId: "req-alpha-0001", kind: "decision", title: "Use camelCase", body: "alpha-only" });
    const beta = await app.inject({ method: "GET", url: "/v1/items", headers: auth("sess-cy-1") });
    expect(beta.json()).toMatchObject({ items: [], revision: 0, hasMore: false });
    const alpha = await app.inject({ method: "GET", url: "/v1/items", headers: auth("sess-bo-1") });
    expect(alpha.json().items).toHaveLength(1);
  });
});

describe("items, revisions and idempotency", () => {
  it("returns only newer items for sinceRevision and bounds the page", async () => {
    for (let i = 1; i <= 5; i++) {
      await post("sess-ada-1", { requestId: `req-page-000${i}`, kind: "message", body: `m${i}` });
    }
    const page = await app.inject({ method: "GET", url: "/v1/items?sinceRevision=1&limit=2", headers: auth("sess-bo-1") });
    const json = page.json();
    expect(json.items.map((i: { body: string }) => i.body)).toEqual(["m2", "m3"]);
    expect(json.hasMore).toBe(true);
    expect(json.revision).toBe(5);
    const tooBig = await app.inject({ method: "GET", url: "/v1/items?limit=201", headers: auth("sess-bo-1") });
    expect(tooBig.statusCode).toBe(400);
  });

  it("replaying a requestId does not duplicate and conflicting payload is rejected", async () => {
    const payload = { requestId: "req-idem-0001", kind: "message", body: "once" };
    const first = await post("sess-ada-1", payload);
    const second = await post("sess-ada-1", payload);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().duplicate).toBe(true);
    expect(second.json().item.id).toBe(first.json().item.id);
    const conflict = await post("sess-ada-1", { ...payload, body: "different" });
    expect(conflict.statusCode).toBe(400);
    const list = await app.inject({ method: "GET", url: "/v1/items", headers: auth("sess-ada-1") });
    expect(list.json().items).toHaveLength(1);
  });

  it("filters by kind", async () => {
    await post("sess-ada-1", { requestId: "req-kind-0001", kind: "message", body: "chat" });
    await post("sess-ada-1", { requestId: "req-kind-0002", kind: "decision", title: "T", body: "decide" });
    const res = await app.inject({ method: "GET", url: "/v1/items?kind=decision", headers: auth("sess-bo-1") });
    expect(res.json().items).toHaveLength(1);
  });
});

describe("input validation, redaction and limits", () => {
  it("rejects invalid payloads with a typed error", async () => {
    const res = await post("sess-ada-1", { requestId: "x", kind: "nope", body: "" });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("INVALID_INPUT");
  });

  it("rejects oversized bodies", async () => {
    const res = await post("sess-ada-1", { requestId: "req-big-00001", kind: "message", body: "a".repeat(9000) });
    expect(res.statusCode).toBe(400);
  });

  it("redacts token-like strings before storing", async () => {
    const secret = "hl_ABCDEFGHIJKLMNOPQRSTUVWX";
    const res = await post("sess-ada-1", { requestId: "req-redact-001", kind: "message", body: `key ${secret} and password=hunter22222` });
    expect(res.json().item.body).not.toContain(secret);
    expect(res.json().item.body).not.toContain("hunter22222");
    expect(redactSecrets("Authorization: Bearer abcdefghijklmnop")).toContain("[REDACTED]");
  });

  it("returns 404 for unknown routes without leaking details", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/rooms/room-beta", headers: auth("sess-ada-1") });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("NOT_FOUND");
  });

  it("never writes credentials to logs", async () => {
    await app.inject({ method: "GET", url: "/v1/room/status", headers: auth("sess-ada-1") });
    await app.inject({ method: "GET", url: "/v1/room/status", headers: { authorization: "Bearer hl_wrongwrongwrongwrong1" } });
    const all = logs.join("\n");
    expect(all.length).toBeGreaterThan(0);
    for (const s of creds.sessions) expect(all).not.toContain(s.token);
    expect(all).not.toContain("hl_wrongwrongwrongwrong1");
  });
});

describe("rate limiting", () => {
  it("returns RATE_LIMITED after the per-credential budget", async () => {
    await app.close();
    await boot({ rateLimitMax: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await app.inject({ method: "GET", url: "/v1/room/status", headers: auth("sess-ada-1") })).statusCode);
    }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
    // A different credential has its own budget.
    const other = await app.inject({ method: "GET", url: "/v1/room/status", headers: auth("sess-bo-1") });
    expect(other.statusCode).toBe(200);
  });
});
