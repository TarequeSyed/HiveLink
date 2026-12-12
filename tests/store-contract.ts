/**
 * Behavioral contract every Store implementation must satisfy. Run against the
 * in-memory store in the default suite and against Firebase (emulator) in
 * `npm run test:firebase`.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Identity } from "@hivelink/protocol";
import type { SessionRecord, Store, StoredEvent } from "@hivelink/server";

const now = () => new Date();
const owner = { uid: "ada", displayName: "Ada" };
const ident = (uid: string, sessionId = `s-${uid}`): Identity => ({ memberId: uid, displayName: uid, sessionId });

function sessionRec(roomId: string, uid: string): SessionRecord {
  const t = now();
  return {
    sessionId: `sess_${randomUUID().slice(0, 8)}`,
    roomId,
    memberUid: uid,
    displayName: uid,
    label: "lab",
    client: "test",
    tokenHash: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
    createdAt: t.toISOString(),
    expiresAt: new Date(t.getTime() + 86_400_000).toISOString(),
  };
}

export function storeContract(name: string, make: () => Store, reopen?: (s: Store) => Promise<Store>) {
  describe(`Store contract: ${name}`, () => {
    const newRoom = async (store: Store, repo?: { remote: string }) => {
      const roomId = `room_${randomUUID().slice(0, 12)}`;
      await store.createRoom({ roomId, name: "R", owner, ...(repo ? { repo } : {}), now: now() });
      return roomId;
    };

    it("creates rooms idempotently and makes the creator leader", async () => {
      const store = make();
      const roomId = `room_${randomUUID().slice(0, 12)}`;
      const a = await store.createRoom({ roomId, name: "R", owner, now: now() });
      const b = await store.createRoom({ roomId, name: "R", owner, now: now() });
      expect([a.created, b.created]).toEqual([true, false]);
      expect((await store.getMember(roomId, "ada"))?.role).toBe("leader");
      expect((await store.listRoomsForUser("ada")).some((r) => r.room.roomId === roomId)).toBe(true);
      expect(await store.getRevision(roomId)).toBe(1);
      await store.close();
    });

    it("assigns unique, gap-free revisions under concurrent writes", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) => store.postItem(roomId, ident("ada"), { requestId: `req-conc-${String(i).padStart(4, "0")}`, kind: "message", body: `m${i}` }, now())),
      );
      const revs = results.map((r) => r.item.revision).sort((a, b) => a - b);
      expect(revs).toEqual(Array.from({ length: 12 }, (_, i) => i + 2));
      const page = await store.listEvents(roomId, 0, 100);
      expect(page.events.map((e) => e.revision)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
      await store.close();
    }, 60_000);

    it("is idempotent per member and requestId and rejects a reused id with new content", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const req = { requestId: "req-idem-0001", kind: "decision" as const, title: "T", body: "B" };
      const a = await store.postItem(roomId, ident("ada"), req, now());
      const b = await store.postItem(roomId, ident("ada"), req, now());
      expect(b.duplicate).toBe(true);
      expect(b.item.id).toBe(a.item.id);
      await expect(store.postItem(roomId, ident("ada"), { ...req, body: "other" }, now())).rejects.toThrow(/different payload/);
      // A different member may use the same requestId.
      expect((await store.postItem(roomId, ident("bo"), req, now())).duplicate).toBe(false);
      await store.close();
    });

    it("pages items and filters by kind", async () => {
      const store = make();
      const roomId = await newRoom(store);
      for (let i = 0; i < 5; i++) await store.postItem(roomId, ident("ada"), { requestId: `req-pg-${i}0000`, kind: i % 2 ? "decision" : "message", body: `b${i}` }, now());
      const p1 = await store.listItems(roomId, { sinceRevision: 0, limit: 3 });
      expect(p1.items.map((i) => i.body)).toEqual(["b0", "b1", "b2"]);
      expect(p1.hasMore).toBe(true);
      const p2 = await store.listItems(roomId, { sinceRevision: p1.items[2]!.revision, limit: 3 });
      expect(p2.items.map((i) => i.body)).toEqual(["b3", "b4"]);
      expect(p2.hasMore).toBe(false);
      const dec = await store.listItems(roomId, { sinceRevision: 0, limit: 10, kind: "decision" });
      expect(dec.items.map((i) => i.body)).toEqual(["b1", "b3"]);
      await store.close();
    });

    it("lets exactly maxUses concurrent redeemers in", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const codeHash = randomUUID().replace(/-/g, "");
      const t = now();
      await store.createInvite({ inviteId: `inv_${randomUUID().slice(0, 6)}`, roomId, codeHash, createdBy: "ada", createdAt: t.toISOString(), expiresAt: new Date(t.getTime() + 60_000).toISOString(), maxUses: 1, uses: 0, revoked: false });
      const results = await Promise.all(["u1", "u2", "u3", "u4"].map((uid) => store.redeemInvite({ codeHash, user: { uid, displayName: uid }, allowRepoMismatch: false, now: now() })));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "exhausted")).toBe(true);
      expect((await store.listInvites(roomId))[0]?.uses).toBe(1);
      await store.close();
    }, 60_000);

    it("checks expiry, revocation and repository identity atomically on redeem", async () => {
      const store = make();
      const roomId = await newRoom(store, { remote: "github.com/acme/app" });
      const t = now();
      const base = { roomId, createdBy: "ada", createdAt: t.toISOString(), maxUses: 5, uses: 0, revoked: false };
      await store.createInvite({ ...base, inviteId: "inv_exp", codeHash: `exp-${roomId}`, expiresAt: new Date(t.getTime() - 1).toISOString() });
      await store.createInvite({ ...base, inviteId: "inv_ok", codeHash: `ok-${roomId}`, expiresAt: new Date(t.getTime() + 60_000).toISOString() });
      const u = { uid: "bo", displayName: "Bo" };
      expect(await store.redeemInvite({ codeHash: `exp-${roomId}`, user: u, repo: { remote: "github.com/acme/app" }, allowRepoMismatch: false, now: now() })).toEqual({ ok: false, reason: "expired" });
      expect(await store.redeemInvite({ codeHash: `ok-${roomId}`, user: u, repo: { remote: "github.com/x/y" }, allowRepoMismatch: false, now: now() })).toEqual({ ok: false, reason: "repo_mismatch" });
      expect(await store.revokeInvite(roomId, "inv_ok", "ada", now())).toBe(true);
      expect(await store.redeemInvite({ codeHash: `ok-${roomId}`, user: u, repo: { remote: "github.com/acme/app" }, allowRepoMismatch: false, now: now() })).toEqual({ ok: false, reason: "revoked" });
      await store.close();
    });

    it("ends a membership and revokes all of that member's sessions in one step", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const t = now();
      await store.createInvite({ inviteId: "inv_m", roomId, codeHash: `m-${roomId}`, createdBy: "ada", createdAt: t.toISOString(), expiresAt: new Date(t.getTime() + 60_000).toISOString(), maxUses: 5, uses: 0, revoked: false });
      await store.redeemInvite({ codeHash: `m-${roomId}`, user: { uid: "bo", displayName: "Bo" }, allowRepoMismatch: false, now: now() });
      const s1 = sessionRec(roomId, "bo");
      const s2 = sessionRec(roomId, "bo");
      const keep = sessionRec(roomId, "ada");
      for (const s of [s1, s2, keep]) await store.createSession(s);
      const { revokedSessionIds } = await store.endMembership(roomId, "bo", "removed", "ada", now());
      expect(revokedSessionIds.sort()).toEqual([s1.sessionId, s2.sessionId].sort());
      expect((await store.getSessionByTokenHash(s1.tokenHash))?.revokedAt).toBeTruthy();
      expect((await store.listSessions(roomId, now())).map((s) => s.sessionId)).toEqual([keep.sessionId]);
      expect((await store.getMember(roomId, "bo"))?.status).toBe("removed");
      expect(await store.redeemInvite({ codeHash: `m-${roomId}`, user: { uid: "bo", displayName: "Bo" }, allowRepoMismatch: false, now: now() })).toEqual({ ok: false, reason: "removed" });
      const actions = (await store.listAudit(roomId, 50)).map((a) => a.action);
      expect(actions).toContain("member.remove");
      expect(actions.filter((a) => a === "session.revoke")).toHaveLength(2);
      await store.close();
    });

    it("emits committed events to listeners in revision order", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const seen: StoredEvent[] = [];
      const off = store.onEvent((r, ev) => r === roomId && seen.push(ev));
      for (let i = 0; i < 3; i++) await store.postItem(roomId, ident("ada"), { requestId: `req-ev-${i}00000`, kind: "message", body: `e${i}` }, now());
      await new Promise((r) => setTimeout(r, 20));
      expect(seen.map((e) => e.item?.body)).toEqual(["e0", "e1", "e2"]);
      off();
      await store.close();
    });

    it("stores presence outside the event log", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const before = await store.getRevision(roomId);
      await store.setPresence(roomId, "sess_x", { lastSeenMs: 123, connected: true, status: "planning" });
      expect((await store.getPresence(roomId))["sess_x"]).toEqual({ lastSeenMs: 123, connected: true, status: "planning" });
      expect(await store.getRevision(roomId)).toBe(before);
      await store.close();
    });

    if (reopen) {
      it("persists state across a store restart", async () => {
        const store = make();
        const roomId = await newRoom(store);
        await store.postItem(roomId, ident("ada"), { requestId: "req-persist-01", kind: "decision", title: "Keep", body: "durable" }, now());
        const s = sessionRec(roomId, "ada");
        await store.createSession(s);
        const again = await reopen(store);
        expect((await again.getRoom(roomId))?.revision).toBe(3);
        expect((await again.listItems(roomId, { sinceRevision: 0, limit: 10 })).items[0]?.body).toBe("durable");
        expect((await again.getSessionByTokenHash(s.tokenHash))?.sessionId).toBe(s.sessionId);
        await again.close();
      });
    }
  });
}
