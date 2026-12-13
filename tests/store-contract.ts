/**
 * Behavioral contract every Store implementation must satisfy. Run against the
 * in-memory store in the default suite and against Firebase (emulator) in
 * `npm run test:firebase`.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PlanningOpSchema, type Identity } from "@hivelink/protocol";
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

    it("versions the project brief and rejects an edit based on an old version", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const a = await store.putBrief(roomId, ident("ada"), { requestId: "req-brief-0001", baseVersion: 0, text: "Marking app for teachers" }, now());
      expect(a.brief.version).toBe(1);
      const b = await store.putBrief(roomId, ident("bo"), { requestId: "req-brief-0002", baseVersion: 1, text: "Marking app for teachers and students" }, now());
      expect(b.brief).toMatchObject({ version: 2, updatedBy: { memberId: "bo" } });
      // Ada still has version 1 open: her save must not overwrite Bo's.
      await expect(store.putBrief(roomId, ident("ada"), { requestId: "req-brief-0003", baseVersion: 1, text: "stale edit" }, now())).rejects.toMatchObject({ name: "StaleVersionError", currentVersion: 2 });
      const retry = await store.putBrief(roomId, ident("bo"), { requestId: "req-brief-0002", baseVersion: 1, text: "Marking app for teachers and students" }, now());
      expect(retry.duplicate).toBe(true);
      expect((await store.getMemory(roomId)).brief?.text).toBe("Marking app for teachers and students");
      await store.close();
    });

    it("creates numbered decisions, versions updates, keeps history, and announces each version", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const d1 = await store.putDecision(roomId, ident("ada"), { requestId: "req-dec-00001", title: "IDs are strings", summary: "userId is a string", affects: ["api", "db"] }, now());
      const d2 = await store.putDecision(roomId, ident("bo"), { requestId: "req-dec-00002", title: "camelCase", summary: "shared fields use camelCase" }, now());
      expect([d1.decision.id, d2.decision.id]).toEqual(["DEC-001", "DEC-002"]);
      expect(d1.decision).toMatchObject({ version: 1, status: "active", affects: ["api", "db"] });
      const up = await store.putDecision(roomId, ident("bo"), { requestId: "req-dec-00003", id: "DEC-001", baseVersion: 1, title: "IDs are strings", summary: "userId is a UUID string", rationale: "stable across services" }, now());
      expect(up.decision).toMatchObject({ id: "DEC-001", version: 2, affects: ["api", "db"], rationale: "stable across services", createdAt: d1.decision.createdAt });
      await expect(store.putDecision(roomId, ident("ada"), { requestId: "req-dec-00004", id: "DEC-001", baseVersion: 1, title: "x", summary: "stale" }, now())).rejects.toMatchObject({ name: "StaleVersionError", currentVersion: 2 });
      await expect(store.putDecision(roomId, ident("ada"), { requestId: "req-dec-00005", id: "DEC-099", baseVersion: 1, title: "x", summary: "y" }, now())).rejects.toThrow(/not found/);
      const mem = await store.getMemory(roomId);
      expect(mem.decisions.map((d) => `${d.id}@${d.version}`)).toEqual(["DEC-001@2", "DEC-002@1"]);
      expect((await store.decisionHistory(roomId, "DEC-001")).map((d) => d.summary)).toEqual(["userId is a string", "userId is a UUID string"]);
      const items = await store.listItems(roomId, { sinceRevision: 0, limit: 10, kind: "decision" });
      expect(items.items.map((i) => `${i.decisionId}@${i.decisionVersion}`)).toEqual(["DEC-001@1", "DEC-002@1", "DEC-001@2"]);
      expect((await store.putDecision(roomId, ident("ada"), { requestId: "req-dec-00001", title: "IDs are strings", summary: "userId is a string", affects: ["api", "db"] }, now())).duplicate).toBe(true);
      expect((await store.getMemory(roomId)).decisions).toHaveLength(2);
      await store.close();
    });

    it("lets exactly one of two concurrent edits of the same version win", async () => {
      const store = make();
      const roomId = await newRoom(store);
      await store.putDecision(roomId, ident("ada"), { requestId: "req-race-0001", title: "T", summary: "v1" }, now());
      const results = await Promise.allSettled([
        store.putDecision(roomId, ident("ada"), { requestId: "req-race-0002", id: "DEC-001", baseVersion: 1, title: "T", summary: "ada's edit" }, now()),
        store.putDecision(roomId, ident("bo"), { requestId: "req-race-0003", id: "DEC-001", baseVersion: 1, title: "T", summary: "bo's edit" }, now()),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected" && (r.reason as Error).name === "StaleVersionError")).toHaveLength(1);
      expect((await store.decisionHistory(roomId, "DEC-001")).map((d) => d.version)).toEqual([1, 2]);
      await store.close();
    }, 60_000);

    // ---- planning (Phase 4) ------------------------------------------------
    const agent = (uid: string, role: "leader" | "member" = "member") => ({ author: ident(uid), role, human: false });
    const person = (uid: string, role: "leader" | "member" = "leader") => ({ author: { memberId: uid, displayName: uid, sessionId: "human" }, role, human: true });
    const op = (store: Store, roomId: string, actor: ReturnType<typeof agent>, rid: string, o: Record<string, unknown>) =>
      store.applyPlanning(roomId, actor, { requestId: `req-plan-${rid}`, op: PlanningOpSchema.parse(o) }, now());
    const userSpec = { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"] };

    it("applies planning ops atomically with a planning event and is idempotent per requestId", async () => {
      const store = make();
      const roomId = await newRoom(store);
      const rev0 = await store.getRevision(roomId);
      const a = await op(store, roomId, agent("ada"), "0001", { op: "contract.propose", name: "User", kind: "type", summary: "User record", spec: userSpec, producers: ["api"], consumers: ["web"] });
      const b = await op(store, roomId, agent("ada"), "0001", { op: "contract.propose", name: "User", kind: "type", summary: "User record", spec: userSpec, producers: ["api"], consumers: ["web"] });
      expect([a.duplicate, b.duplicate]).toEqual([false, true]);
      expect(await store.getRevision(roomId)).toBe(rev0 + 1);
      await expect(op(store, roomId, agent("ada"), "0001", { op: "proposal.create", title: "x", body: "y" })).rejects.toThrow(/requestId/);
      const ev = (await store.listEvents(roomId, rev0, 10)).events;
      expect(ev.map((e) => [e.type, e.data["op"], e.data["id"]])).toEqual([["planning", "contract.propose", "CON-001"]]);
      expect((await store.getPlanning(roomId)).state.contracts[0]?.versions[0]?.status).toBe("review");
      await store.close();
    });

    it("lets exactly one of two concurrent claims win", async () => {
      const store = make();
      const roomId = await newRoom(store);
      await op(store, roomId, agent("ada"), "c001", { op: "task.create", title: "Research", planningOnly: true });
      const results = await Promise.allSettled([
        op(store, roomId, agent("ada"), "c002", { op: "task.claim", taskId: "TASK-001" }),
        op(store, roomId, agent("bo"), "c003", { op: "task.claim", taskId: "TASK-001" }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect((rejected.reason as { code?: string }).code).toBe("CONFLICT");
      const t = (await store.getPlanning(roomId)).state.tasks[0]!;
      expect(t.status).toBe("claimed");
      await store.close();
    }, 60_000);

    it("refuses agent approval and accepts the human leader's", async () => {
      const store = make();
      const roomId = await newRoom(store);
      await op(store, roomId, agent("ada"), "d001", { op: "contract.propose", name: "User", kind: "type", summary: "s", spec: userSpec, producers: ["api"], consumers: [] });
      await expect(op(store, roomId, agent("ada", "leader"), "d002", { op: "contract.decide", contractId: "CON-001", version: 1, outcome: "approved", rationale: "ok" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(op(store, roomId, person("bo", "member"), "d003", { op: "contract.decide", contractId: "CON-001", version: 1, outcome: "approved", rationale: "ok" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await op(store, roomId, person("ada"), "d004", { op: "contract.decide", contractId: "CON-001", version: 1, outcome: "approved", rationale: "ok" });
      expect((await store.getPlanning(roomId)).state.contracts[0]?.versions[0]?.status).toBe("approved");
      await store.close();
    });

    if (reopen) {
      it("keeps the plan across a restart, including lease decisions made at the recorded time", async () => {
        const store = make();
        const roomId = await newRoom(store);
        await op(store, roomId, agent("ada"), "r001", { op: "task.create", title: "A", planningOnly: true });
        await op(store, roomId, agent("ada"), "r002", { op: "task.claim", taskId: "TASK-001" });
        await op(store, roomId, agent("ada"), "r003", { op: "resource.reserve", resource: "src/api", taskId: "TASK-001" });
        const before = await store.getPlanning(roomId);
        const again = await reopen(store);
        expect(await again.getPlanning(roomId)).toEqual(before);
        await again.close();
      });
      it("keeps the brief and every decision version across a restart", async () => {
        const store = make();
        const roomId = await newRoom(store);
        await store.putBrief(roomId, ident("ada"), { requestId: "req-pm-000001", baseVersion: 0, text: "Brief" }, now());
        await store.putDecision(roomId, ident("ada"), { requestId: "req-pm-000002", title: "A", summary: "a1" }, now());
        await store.putDecision(roomId, ident("ada"), { requestId: "req-pm-000003", id: "DEC-001", baseVersion: 1, title: "A", summary: "a2" }, now());
        await store.putDecision(roomId, ident("ada"), { requestId: "req-pm-000004", title: "B", summary: "b1" }, now());
        const before = await store.getMemory(roomId);
        const again = await reopen(store);
        expect(await again.getMemory(roomId)).toEqual(before);
        expect((await again.decisionHistory(roomId, "DEC-001")).map((d) => d.summary)).toEqual(["a1", "a2"]);
        const next = await again.putDecision(roomId, ident("ada"), { requestId: "req-pm-000005", title: "C", summary: "c1" }, now());
        expect(next.decision.id).toBe("DEC-003");
        await again.close();
      });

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
