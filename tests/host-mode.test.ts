/** Host-mode server: invite-gated accounts, server identity, proxy-aware rate limits, durability. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { joinLink, parseJoinLink, verifyIdentityProof } from "@hivelink/protocol";
import { buildServer, FileStore, LocalAccountVerifier, ServerIdentity } from "@hivelink/server";
import { extractTunnelUrl, startTunnel } from "@hivelink/cli";
import { REPO } from "./helpers.js";

let app: FastifyInstance | undefined;
let store: FileStore | undefined;
afterEach(async () => {
  await app?.close();
  await store?.close();
  app = undefined;
  store = undefined;
});

async function boot(dir: string, extra: { joinRateLimitMax?: number } = {}) {
  store = new FileStore(dir);
  const accounts = new LocalAccountVerifier(dir);
  const serverIdentity = new ServerIdentity(dir);
  app = await buildServer({ identity: accounts, accounts, store, serverIdentity, trustProxy: ["127.0.0.1"], ...extra });
  await app.ready();
  return { app, accounts, serverIdentity };
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

async function hostWithRoom(dir: string) {
  const { app: a, accounts } = await boot(dir);
  const host = accounts.createAccount("Ada");
  const room = (await a.inject({ method: "POST", url: "/v1/rooms", headers: auth(host.token), payload: { requestId: "req-host-0001", name: "Marklab", repo: REPO } })).json<{ roomId: string }>();
  const inv = (await a.inject({ method: "POST", url: `/v1/rooms/${room.roomId}/invites`, headers: auth(host.token), payload: {} })).json<{ code: string }>();
  return { a, accounts, host, roomId: room.roomId, code: inv.code };
}

describe("host mode", () => {
  it("reports local auth and a stable, key-derived server id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { app: a, serverIdentity } = await boot(dir);
    const cfg = (await a.inject({ method: "GET", url: "/v1/config" })).json<{ authMode: string; serverId: string }>();
    expect(cfg).toMatchObject({ authMode: "local", serverId: serverIdentity.serverId });
    expect(cfg.serverId).toMatch(/^srv_[0-9a-f]{32}$/);
    await a.close();
    await store!.close();
    app = undefined;
    const again = await boot(dir);
    expect(again.serverIdentity.serverId).toBe(cfg.serverId);
  });

  it("proves its identity by signing a fresh nonce; a copied serverId without the key fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { app: a, serverIdentity } = await boot(dir);
    const nonce = randomBytes(18).toString("base64url");
    const proof = (await a.inject({ method: "GET", url: `/v1/identity?nonce=${nonce}` })).json<{ serverId: string; publicKey: string; signature: string }>();
    expect(verifyIdentityProof(proof, nonce, serverIdentity.serverId)).toBe(true);
    expect(verifyIdentityProof(proof, `${nonce}x`, serverIdentity.serverId)).toBe(false); // replayed proof for another nonce
    // An impostor that copies the public serverId but has its own key.
    const impostor = new ServerIdentity(mkdtempSync(join(tmpdir(), "hivelink-imp-")));
    const forged = { ...impostor.prove(nonce), serverId: serverIdentity.serverId };
    expect(verifyIdentityProof(forged, nonce, serverIdentity.serverId)).toBe(false);
    // ...or that replays the real public key with a signature it cannot make.
    expect(verifyIdentityProof({ ...forged, publicKey: proof.publicKey }, nonce, serverIdentity.serverId)).toBe(false);
    expect((await a.inject({ method: "GET", url: "/v1/identity?nonce=short" })).statusCode).toBe(400);
  });

  it("creates accounts only with a valid invite code, without consuming it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { a, roomId, code } = await hostWithRoom(dir);
    const bad = await a.inject({ method: "POST", url: "/v1/accounts", payload: { displayName: "Mallory", code: "ZZZZZ-ZZZZZ" } });
    expect(bad.statusCode).toBe(404);
    const ok = await a.inject({ method: "POST", url: "/v1/accounts", payload: { displayName: "Bo", code } });
    expect(ok.statusCode).toBe(201);
    const bo = ok.json<{ uid: string; token: string }>();
    expect(bo.token).toMatch(/^hla_/);
    const joined = await a.inject({ method: "POST", url: "/v1/join", headers: auth(bo.token), payload: { code, repo: REPO } });
    expect(joined.json()).toMatchObject({ roomId, role: "member" });
    const inv = await a.inject({ method: "GET", url: `/v1/rooms/${roomId}/invites`, headers: auth(bo.token) });
    expect(inv.statusCode).toBe(403);
    // Account tokens are stored only as hashes.
    expect(readFileSync(join(dir, "accounts.json"), "utf8")).not.toContain(bo.token);
    expect(readFileSync(join(dir, "journal.jsonl"), "utf8")).not.toContain(code);
  });

  it("rate-limits per real client IP behind a local tunnel, not per tunnel process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { app: a } = await boot(dir, { joinRateLimitMax: 2 });
    const tryFrom = (ip: string) => a.inject({ method: "POST", url: "/v1/accounts", headers: { "x-forwarded-for": ip }, payload: { displayName: "x", code: "ZZZZZ-ZZZZZ" } });
    const one = [await tryFrom("203.0.113.1"), await tryFrom("203.0.113.1"), await tryFrom("203.0.113.1")].map((r) => r.statusCode);
    expect(one).toEqual([404, 404, 429]);
    expect((await tryFrom("198.51.100.7")).statusCode).toBe(404);
  });

  it("keeps accounts, rooms and messages across a host server restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { a, host, roomId } = await hostWithRoom(dir);
    const s = (await a.inject({ method: "POST", url: `/v1/rooms/${roomId}/sessions`, headers: auth(host.token), payload: { label: "l", client: "c" } })).json<{ token: string }>();
    await a.inject({ method: "POST", url: "/v1/items", headers: auth(s.token), payload: { requestId: "req-host-0002", kind: "decision", title: "IDs", body: "strings" } });
    await a.close();
    await store!.close();
    app = undefined;
    const { app: b } = await boot(dir);
    const detail = await b.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: auth(host.token) });
    expect(detail.statusCode).toBe(200);
    const items = await b.inject({ method: "GET", url: "/v1/items", headers: auth(s.token) });
    expect(items.json().items[0].body).toBe("strings");
  });

  it("serves a plain help page for join links opened in a browser", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hivelink-host-"));
    const { app: a } = await boot(dir);
    const res = await a.inject({ method: "GET", url: "/join" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("hivelink join");
  });
});

describe("join links", () => {
  it("round-trips server URL and code, keeping the code in the fragment", () => {
    const link = joinLink("https://abc-def.trycloudflare.com", "ABCDE-FGHJK");
    expect(link).toBe("https://abc-def.trycloudflare.com/join#ABCDE-FGHJK");
    expect(parseJoinLink(link)).toEqual({ serverUrl: "https://abc-def.trycloudflare.com", code: "ABCDE-FGHJK" });
    expect(parseJoinLink("https://x.ngrok-free.app/base/join/#C0DE1-23456")).toEqual({ serverUrl: "https://x.ngrok-free.app/base", code: "C0DE1-23456" });
    expect(parseJoinLink("ABCDE-FGHJK")).toEqual({ code: "ABCDE-FGHJK" });
  });
});

describe("tunnels (fake client; real cloudflared/ngrok not exercised)", () => {
  it("extracts public URLs from cloudflared and ngrok output", () => {
    expect(extractTunnelUrl("cloudflare", "2030-01-01T00:00:00Z INF |  https://lucky-cat-123.trycloudflare.com  |")).toBe("https://lucky-cat-123.trycloudflare.com");
    expect(extractTunnelUrl("ngrok", '{"lvl":"info","msg":"started tunnel","name":"command_line","url":"https://ab12.ngrok-free.app"}')).toBe("https://ab12.ngrok-free.app");
    expect(extractTunnelUrl("cloudflare", "INF Requesting new quick Tunnel on trycloudflare.com...")).toBeUndefined();
  });

  it("starts a tunnel client and stops it; reports a missing binary with install help", async () => {
    const fake = join(mkdtempSync(join(tmpdir(), "hivelink-tun-")), "fake.mjs");
    (await import("node:fs")).writeFileSync(fake, "console.error('INF |  https://fake-tunnel-1.trycloudflare.com  |'); setInterval(() => {}, 1000);");
    const t = await startTunnel("cloudflare", 1, { bin: process.execPath, args: [fake], timeoutMs: 10_000 });
    expect(t.url).toBe("https://fake-tunnel-1.trycloudflare.com");
    t.stop();
    await expect(startTunnel("ngrok", 1, { bin: "hivelink-no-such-binary-xyz", timeoutMs: 5000 })).rejects.toThrow(/not installed.*ngrok/s);
  });
});
