/**
 * Local daemon against a real HTTP server (in-memory store): local API security,
 * workspace-to-identity resolution, shared event stream, per-conversation update
 * cursors, server restart with reconnect/resume, and revocation handling.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CredentialStore, Daemon, daemonClientFor, writeProjectConfig, type DaemonInfo } from "@hivelink/local-daemon";
import { buildServer, MemoryStore, TestIdentityVerifier } from "@hivelink/server";
import { bearer, harness, twoPersonRoom, user, waitFor, type Harness } from "./helpers.js";

let h: Harness;
let dir: string;
const daemons: Daemon[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-daemon-"));
});
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop();
  await h?.app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A machine: its own HIVELINK_HOME, a workspace bound to the room, and a running daemon. */
async function machine(name: string, roomId: string, roomName: string, s: { sessionId: string; token: string }) {
  const home = join(dir, `${name}-home`);
  const ws = join(dir, `${name}-ws`);
  mkdirSync(ws, { recursive: true });
  writeProjectConfig(ws, { format_version: 1, serverUrl: h.url!, roomId, project: roomName });
  new CredentialStore(home).setSession({ serverUrl: h.url!, roomId, roomName, sessionId: s.sessionId, token: s.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
  const d = new Daemon({ home, port: 0, heartbeatMs: 200 });
  daemons.push(d);
  const info = await d.start();
  await waitFor(() => d.status()[0]?.state === "online");
  return { home, ws, d, info, client: daemonClientFor(info, ws) };
}

const local = (info: DaemonInfo, path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${info.port}${path}`, { ...init, headers: { authorization: `Bearer ${info.token}`, ...(init.headers as Record<string, string>) } });

describe("local daemon", () => {
  it("protects its loopback API: token, Host header and no browser origins", async () => {
    h = await harness({}, true);
    const { roomId, ada } = await twoPersonRoom(h);
    const a = await machine("ada", roomId, "Marklab", ada);
    expect((await fetch(`http://127.0.0.1:${a.info.port}/local/status`)).status).toBe(401);
    expect((await local(a.info, "/local/status", { headers: { origin: "http://evil.example" } })).status).toBe(403);
    const rebinding = await new Promise<number>((resolve) => {
      void import("node:http").then(({ request }) => {
        const req = request({ host: "127.0.0.1", port: a.info.port, path: "/local/status", headers: { host: "evil.example", authorization: `Bearer ${a.info.token}` } }, (res) => resolve(res.statusCode ?? 0));
        req.end();
      });
    });
    expect(rebinding).toBe(403);
    expect((await local(a.info, "/local/status")).status).toBe(200);
    // The daemon status never contains the session token.
    expect(JSON.stringify(await (await local(a.info, "/local/status")).json())).not.toContain(ada.token);
  });

  it("gives each machine's agents their own identity and relays messages both ways", async () => {
    h = await harness({}, true);
    const { roomId, ada, bo } = await twoPersonRoom(h);
    const a = await machine("ada", roomId, "Marklab", ada);
    const b = await machine("bo", roomId, "Marklab", bo);
    expect((await a.client.status()).identity.sessionId).toBe(ada.sessionId);
    expect((await b.client.status()).identity.sessionId).toBe(bo.sessionId);
    await a.client.post({ requestId: "req-d-000001", kind: "decision", title: "IDs are strings", body: "userId is a string" });
    await b.client.post({ requestId: "req-d-000002", kind: "message", body: "ack from bo" });
    expect((await b.client.list({ kind: "decision" })).items[0]?.author.sessionId).toBe(ada.sessionId);
    expect((await a.client.list({ kind: "message" })).items[0]?.author.sessionId).toBe(bo.sessionId);
    // A workspace that is not a HiveLink project is rejected.
    const stranger = daemonClientFor(a.info, dir);
    await expect(stranger.status()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("serves per-conversation updates from the shared stream and skips this machine's own items", async () => {
    h = await harness({}, true);
    const { roomId, ada, bo } = await twoPersonRoom(h);
    const a = await machine("ada", roomId, "Marklab", ada);
    const b = await machine("bo", roomId, "Marklab", bo);
    const updates = async (conv: string) =>
      (await (await local(b.info, `/local/updates?workspace=${encodeURIComponent(b.ws)}&conversation=${conv}`)).json()) as { items: { body: string }[]; stale: boolean };

    await a.client.post({ requestId: "req-u-000001", kind: "decision", title: "D1", body: "first" });
    await waitFor(() => b.d.status()[0]!.cachedItems === 1);
    expect((await updates("c1")).items.map((i) => i.body)).toEqual(["first"]); // new conversation: baseline
    expect((await updates("c1")).items).toEqual([]);
    await a.client.post({ requestId: "req-u-000002", kind: "message", body: "second" });
    await b.client.post({ requestId: "req-u-000003", kind: "message", body: "bo's own" });
    await waitFor(() => b.d.status()[0]!.cachedItems === 3);
    const next = await updates("c1");
    expect(next.items.map((i) => i.body)).toEqual(["second"]);
    expect(next.stale).toBe(false);
    // Another conversation has its own cursor.
    expect((await updates("c2")).items.map((i) => i.body)).toEqual(["first", "second"]);
    const before = await h.store.getRevision(roomId);
    await updates("c1");
    expect(await h.store.getRevision(roomId)).toBe(before);
  });

  it("reconnects after a server restart and resumes from its last revision without gaps", async () => {
    const store = new MemoryStore();
    h = await harness({ store }, true);
    const port = (h.app.server.address() as AddressInfo).port;
    const { roomId, ada, bo } = await twoPersonRoom(h);
    const b = await machine("bo", roomId, "Marklab", bo);
    const a = await machine("ada", roomId, "Marklab", ada);
    await a.client.post({ requestId: "req-r-000001", kind: "message", body: "before restart" });
    await waitFor(() => b.d.status()[0]!.cachedItems === 1);

    await h.app.close();
    await waitFor(() => b.d.status()[0]!.state === "reconnecting");
    await expect(b.client.post({ requestId: "req-r-000009", kind: "message", body: "while down" })).rejects.toMatchObject({ code: "OFFLINE" });
    // Written while the daemon was disconnected (directly to the durable store).
    await store.postItem(roomId, { memberId: "ada", displayName: "ADA", sessionId: ada.sessionId }, { requestId: "req-r-000002", kind: "message", body: "during outage" }, new Date());

    h.app = await buildServer({ identity: new TestIdentityVerifier(), store });
    await h.app.listen({ host: "127.0.0.1", port });
    await waitFor(() => b.d.status()[0]!.state === "online", 15_000);
    await a.client.post({ requestId: "req-r-000003", kind: "message", body: "after restart" });
    await waitFor(() => b.d.status()[0]!.cachedItems === 3, 10_000);
    const res = (await (await local(b.info, `/local/updates?workspace=${encodeURIComponent(b.ws)}&conversation=x`)).json()) as { items: { body: string }[] };
    expect(res.items.map((i) => i.body)).toEqual(["before restart", "during outage", "after restart"]);
  }, 30_000);

  it("stops using a revoked session and does not silently recreate it", async () => {
    h = await harness({}, true);
    const { roomId, bo } = await twoPersonRoom(h);
    const b = await machine("bo", roomId, "Marklab", bo);
    await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/sessions/${bo.sessionId}`, headers: user("ada") });
    await waitFor(() => b.d.status()[0]?.state === "revoked");
    expect(new CredentialStore(b.home).session(h.url!, roomId)?.revoked).toBe(true);
    await expect(b.client.status()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(401);
  });

  it("heartbeats over the stream so teammates see presence and reported status", async () => {
    h = await harness({}, true);
    const { roomId, ada, bo } = await twoPersonRoom(h);
    const a = await machine("ada", roomId, "Marklab", ada);
    await a.client.heartbeat("implementing login");
    await waitFor(async () => {
      const s = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("bo") })).json().sessions as { sessionId: string; presence: string; reportedStatus?: string }[];
      const mine = s.find((x) => x.sessionId === ada.sessionId);
      return mine?.presence === "online" && mine.reportedStatus === "implementing login";
    });
    const detail = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("bo") })).json().sessions as { sessionId: string; presence: string }[];
    expect(detail.find((x) => x.sessionId === bo.sessionId)?.presence).toBe("unknown");
    await a.d.stop();
    daemons.splice(daemons.indexOf(a.d), 1);
    await waitFor(async () => {
      const s = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("bo") })).json().sessions as { sessionId: string; presence: string }[];
      return s.find((x) => x.sessionId === ada.sessionId)?.presence === "offline";
    });
  });
});
