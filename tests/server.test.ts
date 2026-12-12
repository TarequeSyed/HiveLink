import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { redactSecrets } from "@hivelink/protocol";
import { bearer, createRoom, harness, invite, join, REPO, session, twoPersonRoom, user, waitFor, type Harness } from "./helpers.js";

let h: Harness;
afterEach(async () => {
  await h?.app.close();
});

const post = (token: string, payload: Record<string, unknown>) => h.app.inject({ method: "POST", url: "/v1/items", headers: bearer(token), payload });

describe("authentication", () => {
  it("rejects missing, malformed and unknown credentials with one generic error", async () => {
    h = await harness();
    for (const headers of [{}, { authorization: "Basic abc" }, bearer("hl_notarealtoken000000000000"), bearer("not-a-firebase-token")]) {
      const res = await h.app.inject({ method: "GET", url: "/v1/rooms", headers });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    }
  });

  it("serves only public config without credentials", async () => {
    h = await harness();
    const res = await h.app.inject({ method: "GET", url: "/v1/config" });
    expect(res.json()).toMatchObject({ protocolVersion: 1, authMode: "test" });
  });

  it("keeps human and agent credentials apart", async () => {
    h = await harness();
    const { roomId, ada } = await twoPersonRoom(h);
    const agentAsHuman = await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/invites`, headers: bearer(ada.token), payload: {} });
    expect(agentAsHuman.statusCode).toBe(403);
    const humanAsAgent = await h.app.inject({ method: "POST", url: "/v1/items", headers: user("ada"), payload: { requestId: "req-00000001", kind: "message", body: "x" } });
    expect(humanAsAgent.statusCode).toBe(403);
  });

  it("rejects a revoked human credential", async () => {
    h = await harness();
    const tok = user("ada").authorization.slice(7);
    h.identity.revoke(tok);
    expect((await h.app.inject({ method: "GET", url: "/v1/rooms", headers: user("ada") })).statusCode).toBe(401);
  });
});

describe("rooms and membership", () => {
  it("creates a room idempotently per requestId with the creator as leader", async () => {
    h = await harness();
    const payload = { requestId: "req-create-0001", name: "Marklab", repo: REPO };
    const a = await h.app.inject({ method: "POST", url: "/v1/rooms", headers: user("ada"), payload });
    const b = await h.app.inject({ method: "POST", url: "/v1/rooms", headers: user("ada"), payload });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    expect(b.json().roomId).toBe(a.json().roomId);
    expect(a.json()).toMatchObject({ role: "leader", name: "Marklab", repo: REPO });
    const list = await h.app.inject({ method: "GET", url: "/v1/rooms", headers: user("ada") });
    expect(list.json().rooms).toHaveLength(1);
  });

  it("rejects repository remotes that are not normalized (e.g. with credentials)", async () => {
    h = await harness();
    const res = await h.app.inject({
      method: "POST",
      url: "/v1/rooms",
      headers: user("ada"),
      payload: { requestId: "req-create-0002", name: "X", repo: { remote: "https://user:pw@github.com/a/b.git" } },
    });
    expect(res.statusCode).toBe(400);
  });

  it("hides rooms from non-members (404, not 403)", async () => {
    h = await harness();
    const roomId = await createRoom(h);
    const res = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("mallory") });
    expect(res.statusCode).toBe(404);
    const unknown = await h.app.inject({ method: "GET", url: "/v1/rooms/room_doesnotexist", headers: user("mallory") });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().message).toBe(res.json().message);
  });

  it("shows human members separately from agent sessions", async () => {
    h = await harness();
    const { roomId, ada } = await twoPersonRoom(h);
    await session(h, roomId, "ada", "ada-laptop-2");
    const res = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("bo") });
    const body = res.json();
    expect(body.members.map((m: { uid: string; role: string }) => [m.uid, m.role])).toEqual([
      ["ada", "leader"],
      ["bo", "member"],
    ]);
    expect(body.sessions).toHaveLength(3);
    expect(body.sessions.filter((s: { memberUid: string }) => s.memberUid === "ada")).toHaveLength(2);
    expect(body.you).toEqual({ uid: "bo", role: "member" });
    expect(JSON.stringify(body)).not.toContain(ada.token);
  });

  it("the only leader cannot leave; a member can, which revokes their sessions", async () => {
    h = await harness();
    const { roomId, bo } = await twoPersonRoom(h);
    expect((await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/leave`, headers: user("ada"), payload: {} })).statusCode).toBe(409);
    const left = await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/leave`, headers: user("bo"), payload: {} });
    expect(left.json()).toMatchObject({ left: true, revokedSessions: 1 });
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(401);
    expect((await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("bo") })).statusCode).toBe(404);
  });

  it("leader removal revokes sessions and blocks rejoining with a new invite", async () => {
    h = await harness();
    const { roomId, bo } = await twoPersonRoom(h);
    const r = await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/members/bo`, headers: user("ada") });
    expect(r.json()).toMatchObject({ removed: true, revokedSessions: 1 });
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(401);
    const { code } = await invite(h, roomId);
    expect((await join(h, code, "bo")).statusCode).toBe(403);
  });

  it("records an audit trail of membership and credential actions", async () => {
    h = await harness();
    const { roomId } = await twoPersonRoom(h);
    const audit = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}/audit`, headers: user("ada") });
    expect(audit.json().audit.map((a: { action: string }) => a.action)).toEqual([
      "room.create",
      "invite.create",
      "member.join",
      "session.create",
      "session.create",
    ]);
    expect((await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}/audit`, headers: user("bo") })).statusCode).toBe(403);
  });
});

describe("invites", () => {
  it("joins with a valid code, case and dash insensitive, without consuming a use on rejoin", async () => {
    h = await harness();
    const roomId = await createRoom(h);
    const { code } = await invite(h, roomId, "ada", { maxUses: 2 });
    const first = await join(h, code.toLowerCase().replace("-", " "), "bo");
    expect(first.json()).toMatchObject({ roomId, role: "member", repoCheck: "match", alreadyMember: false });
    const again = await join(h, code, "bo");
    expect(again.json().alreadyMember).toBe(true);
    const inv = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}/invites`, headers: user("ada") });
    expect(inv.json().invites[0].uses).toBe(1);
    expect(JSON.stringify(inv.json())).not.toContain(code.replace("-", ""));
  });

  it("wrong, expired, revoked and exhausted codes all fail with the same response", async () => {
    h = await harness();
    const roomId = await createRoom(h);
    const expired = await invite(h, roomId, "ada", { ttlMinutes: 1 });
    const revoked = await invite(h, roomId);
    const single = await invite(h, roomId, "ada", { maxUses: 1 });
    await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/invites/${revoked.inviteId}`, headers: user("ada") });
    expect((await join(h, single.code, "u1")).statusCode).toBe(200);
    h.clock.advance(61_000);
    const results = await Promise.all([
      join(h, "ZZZZZ-ZZZZZ", "u2"),
      join(h, expired.code, "u3"),
      join(h, revoked.code, "u4"),
      join(h, single.code, "u5"),
    ]);
    for (const r of results) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ code: "NOT_FOUND", message: "Invite code is invalid or has expired" });
    }
    expect((await join(h, "not a code!!", "u6")).statusCode).toBe(400);
  });

  it("concurrent joins cannot exceed maxUses", async () => {
    h = await harness();
    const roomId = await createRoom(h);
    const { code } = await invite(h, roomId, "ada", { maxUses: 2 });
    const results = await Promise.all(["u1", "u2", "u3", "u4", "u5", "u6"].map((u) => join(h, code, u)));
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(2);
    const detail = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("ada") });
    expect(detail.json().members).toHaveLength(3);
  });

  it("only the leader manages invites", async () => {
    h = await harness();
    const { roomId } = await twoPersonRoom(h);
    expect((await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/invites`, headers: user("bo"), payload: {} })).statusCode).toBe(403);
    expect((await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}/invites`, headers: user("bo") })).statusCode).toBe(403);
    expect((await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/invites`, headers: user("mallory"), payload: {} })).statusCode).toBe(404);
  });

  it("blocks joining from a different repository unless explicitly overridden", async () => {
    h = await harness();
    const roomId = await createRoom(h);
    const { code } = await invite(h, roomId);
    const wrong = await join(h, code, "bo", { remote: "github.com/someone/other" });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().code).toBe("REPO_MISMATCH");
    expect((await join(h, code, "cy", null)).json().code).toBe("REPO_MISMATCH");
    const fork = await join(h, code, "bo", { remote: "github.com/bo/marklab-fork" }, true);
    expect(fork.json().repoCheck).toBe("mismatch_allowed");
    const audit = await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}/audit`, headers: user("ada") });
    expect(audit.json().audit.find((a: { action: string }) => a.action === "member.join").details.repoCheck).toBe("mismatch_allowed");
  });

  it("rate-limits join attempts per IP", async () => {
    h = await harness({ joinRateLimitMax: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await join(h, "ZZZZZ-ZZZZZ", `u${i}`)).statusCode);
    expect(codes).toEqual([404, 404, 404, 429, 429]);
  });
});

describe("agent sessions, items and room isolation", () => {
  it("derives identity from the session token and isolates rooms", async () => {
    h = await harness();
    const { ada, bo } = await twoPersonRoom(h);
    const other = await createRoom(h, "cy", "Other");
    const cy = await session(h, other, "cy");
    const pub = await post(ada.token, { requestId: "req-iso-0001", kind: "decision", title: "IDs are strings", body: "userId is a string", roomId: other });
    expect(pub.json().item.author).toMatchObject({ memberId: "ada", sessionId: ada.sessionId });
    expect((await h.app.inject({ method: "GET", url: "/v1/items", headers: bearer(bo.token) })).json().items).toHaveLength(1);
    expect((await h.app.inject({ method: "GET", url: `/v1/items?roomId=${other}`, headers: bearer(cy.token) })).json().items).toHaveLength(0);
    const st = await h.app.inject({ method: "GET", url: `/v1/rooms/${other}`, headers: bearer(ada.token) });
    expect(st.statusCode).toBe(404);
  });

  it("keeps Phase 1 item semantics: idempotent requestIds, revisions, bounded pages", async () => {
    h = await harness();
    const { ada, bo } = await twoPersonRoom(h);
    const base = (await h.app.inject({ method: "GET", url: "/v1/items", headers: bearer(bo.token) })).json().revision as number;
    for (let i = 1; i <= 5; i++) await post(ada.token, { requestId: `req-page-000${i}`, kind: "message", body: `m${i}` });
    const page = (await h.app.inject({ method: "GET", url: `/v1/items?sinceRevision=${base + 1}&limit=2`, headers: bearer(bo.token) })).json();
    expect(page.items.map((i: { body: string }) => i.body)).toEqual(["m2", "m3"]);
    expect(page.hasMore).toBe(true);
    const dup = await post(ada.token, { requestId: "req-page-0001", kind: "message", body: "m1" });
    expect(dup.json().duplicate).toBe(true);
    expect((await post(ada.token, { requestId: "req-page-0001", kind: "message", body: "changed" })).statusCode).toBe(409);
    expect((await h.app.inject({ method: "GET", url: "/v1/items?limit=201", headers: bearer(bo.token) })).statusCode).toBe(400);
  });

  it("revocation takes effect immediately, and only the owner or leader can revoke", async () => {
    h = await harness();
    const { roomId, ada, bo } = await twoPersonRoom(h);
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(200); // now cached
    const byMember = await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/sessions/${ada.sessionId}`, headers: user("bo") });
    expect(byMember.statusCode).toBe(403);
    const byLeader = await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/sessions/${bo.sessionId}`, headers: user("ada") });
    expect(byLeader.statusCode).toBe(200);
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(401);
    const self = await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/sessions/${ada.sessionId}`, headers: bearer(ada.token) });
    expect(self.statusCode).toBe(200);
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(ada.token) })).statusCode).toBe(401);
  });

  it("expires sessions after their lifetime", async () => {
    h = await harness({ sessionTtlDays: 1 });
    const { bo } = await twoPersonRoom(h);
    h.clock.advance(86_400_000 + 1);
    expect((await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(bo.token) })).statusCode).toBe(401);
  });
});

describe("presence", () => {
  it("is unknown until observed, online after a heartbeat, offline after it goes stale", async () => {
    h = await harness();
    const { roomId, ada, bo } = await twoPersonRoom(h);
    const presence = async () => {
      const s = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("ada") })).json().sessions as { sessionId: string; presence: string; reportedStatus?: string }[];
      return Object.fromEntries(s.map((x) => [x.sessionId, x]));
    };
    expect((await presence())[ada.sessionId]?.presence).toBe("unknown");
    await h.app.inject({ method: "POST", url: "/v1/heartbeat", headers: bearer(ada.token), payload: { status: "planning" } });
    const p1 = await presence();
    expect(p1[ada.sessionId]).toMatchObject({ presence: "online", reportedStatus: "planning" });
    expect(p1[bo.sessionId]?.presence).toBe("unknown");
    h.clock.advance(61_000);
    expect((await presence())[ada.sessionId]?.presence).toBe("offline");
  });
});

describe("event stream", () => {
  it("replays missed events, then streams live ones, and closes on revocation", async () => {
    h = await harness({}, true);
    const { roomId, ada, bo } = await twoPersonRoom(h);
    await post(ada.token, { requestId: "req-ws-00001", kind: "decision", title: "D1", body: "before connect" });
    const ws = new WebSocket(`${h.url!.replace("http", "ws")}/v1/stream?sinceRevision=0`, { headers: bearer(bo.token) });
    const msgs: { type: string; event?: { revision: number; type: string; item?: { body: string } }; code?: string }[] = [];
    let closeCode = 0;
    ws.on("message", (m: Buffer) => msgs.push(JSON.parse(m.toString("utf8")) as (typeof msgs)[number]));
    ws.on("close", (c) => (closeCode = c));
    await waitFor(() => msgs.some((m) => m.type === "ready"));
    const replayed = msgs.filter((m) => m.type === "event").map((m) => m.event!.type);
    expect(replayed).toEqual(["room.created", "invite.created", "member.joined", "session.created", "session.created", "decision"]);
    await post(ada.token, { requestId: "req-ws-00002", kind: "message", body: "live" });
    await waitFor(() => msgs.some((m) => m.event?.item?.body === "live"));
    const revs = msgs.filter((m) => m.type === "event").map((m) => m.event!.revision);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(new Set(revs).size).toBe(revs.length);
    // Presence is online while connected.
    const sess = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("ada") })).json().sessions as { sessionId: string; presence: string }[];
    expect(sess.find((s) => s.sessionId === bo.sessionId)?.presence).toBe("online");
    await h.app.inject({ method: "DELETE", url: `/v1/rooms/${roomId}/sessions/${bo.sessionId}`, headers: user("ada") });
    await waitFor(() => closeCode !== 0);
    expect(closeCode).toBe(4001);
    // Disconnect is observed as offline.
    await waitFor(async () => {
      const s = (await h.app.inject({ method: "GET", url: `/v1/rooms/${roomId}`, headers: user("ada") })).json().sessions as { sessionId: string }[];
      return !s.some((x) => x.sessionId === bo.sessionId);
    });
  });

  it("refuses stream upgrades without an agent session", async () => {
    h = await harness({}, true);
    const res = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${h.url!.replace("http", "ws")}/v1/stream`);
      ws.on("unexpected-response", (_q, r) => resolve(r.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(res).toBe(401);
  });
});

describe("secrets", () => {
  it("never writes tokens or invite codes to logs, and redacts secrets in item bodies", async () => {
    h = await harness();
    const { ada, code } = await twoPersonRoom(h);
    const res = await post(ada.token, { requestId: "req-redact-01", kind: "message", body: `here is ${ada.token} and password=hunter22222` });
    expect(res.json().item.body).not.toContain(ada.token);
    expect(res.json().item.body).not.toContain("hunter22222");
    await h.app.inject({ method: "GET", url: "/v1/rooms", headers: bearer("hl_wrongwrongwrongwrongwrong") });
    const all = h.logs.join("\n");
    expect(all.length).toBeGreaterThan(0);
    for (const secret of [ada.token, code, code.replace("-", ""), "hl_wrongwrongwrongwrongwrong", "test-id:"]) expect(all).not.toContain(secret);
    expect(redactSecrets("Authorization: Bearer abcdefghijklmnop")).toContain("[REDACTED]");
  });
});
