import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp, type App } from "firebase-admin/app";
import { getDatabase, type Database } from "firebase-admin/database";
import { getFirestore, type DocumentReference, type Firestore, type Transaction } from "firebase-admin/firestore";
import type {
  Author,
  Brief,
  Decision,
  Identity,
  ListItemsQuery,
  ListItemsResponse,
  MemoryState,
  PostItemRequest,
  PostItemResponse,
  PutBriefRequest,
  PutBriefResponse,
  PutDecisionRequest,
  PutDecisionResponse,
  RepoIdentity,
  PlanningOp,
  PlanningOpResponse,
  PlanningState,
} from "@hivelink/protocol";
import { applyPlanningOp, emptyPlanning, type Actor } from "../planning/rules.js";
import {
  planningEvent,
  planningFingerprint,
  briefEvent,
  briefFingerprint,
  buildDecision,
  buildItemEvent,
  checkBase,
  checkInvite,
  checkRepo,
  decisionEvent,
  decisionFingerprint,
  decisionIdFor,
  isActive,
  itemFingerprint,
  padRevision,
  requestKey,
  systemEvent,
} from "./rules.js";
import {
  NotFoundError,
  RequestIdConflictError,
  type AuditRecord,
  type EventListener,
  type InviteRecord,
  type MemberRecord,
  type PresenceRecord,
  type RedeemResult,
  type RoomRecord,
  type SessionRecord,
  type Store,
  type StoredEvent,
  type UserRef,
} from "./types.js";

export interface FirebaseStoreOptions {
  projectId: string;
  databaseURL: string;
  /** Optional usage counters for development measurement. */
  usage?: UsageCounters;
}

/** Approximate operation counts, for development measurement only (not billing data). */
export interface UsageCounters {
  firestoreReads: number;
  firestoreWrites: number;
  firestoreTransactions: number;
  rtdbReads: number;
  rtdbWrites: number;
}
export const newUsageCounters = (): UsageCounters => ({
  firestoreReads: 0,
  firestoreWrites: 0,
  firestoreTransactions: 0,
  rtdbReads: 0,
  rtdbWrites: 0,
});

type Pending = StoredEvent[];

/**
 * Every room change goes through one transaction on the room document, so simultaneous writers retry.
 * Firestore's default of 5 attempts gave up under bursts (seen with 12 concurrent writes on a loaded
 * machine). Retries back off exponentially, so 25 attempts covers bursts without hammering the database.
 */
const ROOM_TX_ATTEMPTS = 25;

/**
 * Firebase Store. Durable state lives in Cloud Firestore, presence in the
 * Realtime Database. All access is server-side through the Admin SDK; security
 * rules deny every client. Layout:
 *
 *   rooms/{roomId}                       room record incl. monotonic `revision`
 *   rooms/{roomId}/members/{uid}
 *   rooms/{roomId}/events/{revision12}   append-only event log (messages, decisions, system)
 *   rooms/{roomId}/requests/{uid__reqId} idempotency keys
 *   rooms/{roomId}/audit/{auto}
 *   invites/{codeHash}                   lookup by hash of the invite code
 *   sessionTokens/{tokenHash}            lookup by hash of the agent session token
 *   RTDB presence/{roomId}/{sessionId}   heartbeat timestamps (not in Firestore)
 *
 * Every state change increments rooms/{roomId}.revision in the same transaction
 * as the event write. Firestore sustains about one write per second per document,
 * so a single room serializes writes at roughly that rate (fine for team-sized rooms).
 */
export class FirebaseStore implements Store {
  readonly kind = "firebase" as const;
  private readonly app: App;
  private readonly db: Firestore;
  private readonly rtdb: Database;
  private readonly listeners = new Set<EventListener>();
  readonly usage: UsageCounters;

  constructor(opts: FirebaseStoreOptions) {
    this.app = initializeApp({ projectId: opts.projectId, databaseURL: opts.databaseURL }, `hivelink-${randomUUID()}`);
    this.db = getFirestore(this.app);
    this.db.settings({ ignoreUndefinedProperties: true });
    this.rtdb = getDatabase(this.app);
    this.usage = opts.usage ?? newUsageCounters();
  }

  private room(roomId: string) {
    return this.db.collection("rooms").doc(roomId);
  }

  private emit(roomId: string, events: Pending) {
    for (const ev of events) for (const l of this.listeners) l(roomId, ev);
  }

  /**
   * Runs `fn` in a transaction that owns the room revision. `fn` must do all its
   * reads first, then call `append` for each event. Events are emitted only after commit.
   */
  private async inRoomTx<T>(
    roomId: string,
    fn: (tx: Transaction, room: RoomRecord, append: (make: (rev: number) => StoredEvent, audit?: Omit<AuditRecord, "at">) => StoredEvent) => Promise<T>,
  ): Promise<T> {
    let pending: Pending = [];
    const result = await this.db.runTransaction(async (tx) => {
      pending = [];
      this.usage.firestoreTransactions++;
      const ref = this.room(roomId);
      const snap = await tx.get(ref);
      this.usage.firestoreReads++;
      if (!snap.exists) throw new NotFoundError("room");
      const room = snap.data() as RoomRecord;
      let revision = room.revision;
      const writesAfterReads: (() => void)[] = [];
      const append = (make: (rev: number) => StoredEvent, audit?: Omit<AuditRecord, "at">) => {
        revision += 1;
        const ev = make(revision);
        pending.push(ev);
        writesAfterReads.push(() => {
          tx.set(ref.collection("events").doc(padRevision(ev.revision)), ev);
          this.usage.firestoreWrites++;
          if (audit) {
            tx.set(ref.collection("audit").doc(), { ...audit, at: ev.at });
            this.usage.firestoreWrites++;
          }
        });
        return ev;
      };
      const out = await fn(tx, room, append);
      for (const w of writesAfterReads) w();
      if (revision !== room.revision) {
        tx.update(ref, { revision });
        this.usage.firestoreWrites++;
      }
      return out;
    }, { maxAttempts: ROOM_TX_ATTEMPTS });
    this.emit(roomId, pending);
    return result;
  }

  async createRoom(input: { roomId: string; name: string; owner: UserRef; repo?: RepoIdentity; now: Date }) {
    const ref = this.room(input.roomId);
    const at = input.now.toISOString();
    let created = false;
    let pending: Pending = [];
    const room = await this.db.runTransaction(async (tx) => {
      this.usage.firestoreTransactions++;
      pending = [];
      const snap = await tx.get(ref);
      this.usage.firestoreReads++;
      if (snap.exists) {
        created = false;
        return snap.data() as RoomRecord;
      }
      created = true;
      const ev = systemEvent(1, "room.created", input.owner.uid, input.now, { name: input.name });
      const rec: RoomRecord = {
        roomId: input.roomId,
        name: input.name,
        ownerUid: input.owner.uid,
        ...(input.repo ? { repo: input.repo } : {}),
        createdAt: at,
        revision: 1,
      };
      const member: MemberRecord = {
        roomId: input.roomId,
        uid: input.owner.uid,
        displayName: input.owner.displayName,
        role: "leader",
        status: "active",
        joinedAt: at,
        updatedAt: at,
      };
      tx.set(ref, rec);
      tx.set(ref.collection("members").doc(member.uid), member);
      tx.set(ref.collection("events").doc(padRevision(1)), ev);
      tx.set(ref.collection("audit").doc(), {
        at,
        actorUid: input.owner.uid,
        action: "room.create",
        details: { name: input.name, repo: input.repo?.remote ?? "" },
      } satisfies AuditRecord);
      this.usage.firestoreWrites += 4;
      pending = [ev];
      return rec;
    });
    if (created) this.emit(input.roomId, pending);
    return { room, created };
  }

  async getRoom(roomId: string) {
    const snap = await this.room(roomId).get();
    this.usage.firestoreReads++;
    return snap.exists ? (snap.data() as RoomRecord) : undefined;
  }

  async listRoomsForUser(uid: string) {
    const q = await this.db.collectionGroup("members").where("uid", "==", uid).where("status", "==", "active").get();
    this.usage.firestoreReads += Math.max(1, q.size);
    const out: { room: RoomRecord; member: MemberRecord }[] = [];
    for (const d of q.docs) {
      const member = d.data() as MemberRecord;
      const room = await this.getRoom(member.roomId);
      if (room) out.push({ room, member });
    }
    return out;
  }

  async getMember(roomId: string, uid: string) {
    const snap = await this.room(roomId).collection("members").doc(uid).get();
    this.usage.firestoreReads++;
    return snap.exists ? (snap.data() as MemberRecord) : undefined;
  }

  async listMembers(roomId: string) {
    const q = await this.room(roomId).collection("members").get();
    this.usage.firestoreReads += Math.max(1, q.size);
    return q.docs.map((d) => d.data() as MemberRecord);
  }

  async createInvite(invite: InviteRecord) {
    await this.inRoomTx(invite.roomId, (tx, _room, append) => {
      tx.create(this.db.collection("invites").doc(invite.codeHash), invite);
      this.usage.firestoreWrites++;
      append((r) => systemEvent(r, "invite.created", invite.createdBy, new Date(invite.createdAt), { inviteId: invite.inviteId }), {
        actorUid: invite.createdBy,
        action: "invite.create",
        details: { inviteId: invite.inviteId, expiresAt: invite.expiresAt, maxUses: invite.maxUses },
      });
      return Promise.resolve();
    });
  }

  async listInvites(roomId: string) {
    const q = await this.db.collection("invites").where("roomId", "==", roomId).get();
    this.usage.firestoreReads += Math.max(1, q.size);
    return q.docs.map((d) => d.data() as InviteRecord);
  }

  async revokeInvite(roomId: string, inviteId: string, actorUid: string, now: Date) {
    return this.inRoomTx(roomId, async (tx, _room, append) => {
      const q = await tx.get(this.db.collection("invites").where("roomId", "==", roomId).where("inviteId", "==", inviteId).limit(1));
      this.usage.firestoreReads++;
      const doc = q.docs[0];
      if (!doc) return false;
      const inv = doc.data() as InviteRecord;
      if (!inv.revoked) {
        tx.update(doc.ref, { revoked: true });
        this.usage.firestoreWrites++;
        append((r) => systemEvent(r, "invite.revoked", actorUid, now, { inviteId }), {
          actorUid,
          action: "invite.revoke",
          details: { inviteId },
        });
      }
      return true;
    });
  }

  async peekInvite(codeHash: string, now: Date) {
    const snap = await this.db.collection("invites").doc(codeHash).get();
    this.usage.firestoreReads++;
    return checkInvite(snap.exists ? (snap.data() as InviteRecord) : undefined, now) === undefined;
  }

  async redeemInvite(input: { codeHash: string; user: UserRef; repo?: RepoIdentity; allowRepoMismatch: boolean; now: Date }): Promise<RedeemResult> {
    const inviteRef = this.db.collection("invites").doc(input.codeHash);
    // Resolve the room outside the transaction (the invite's room never changes),
    // then re-read the invite inside the transaction for the authoritative check.
    const pre = await inviteRef.get();
    this.usage.firestoreReads++;
    if (!pre.exists) return { ok: false, reason: "not_found" };
    const roomId = (pre.data() as InviteRecord).roomId;
    return this.inRoomTx<RedeemResult>(roomId, async (tx, room, append) => {
      const invSnap = await tx.get(inviteRef);
      const memberRef = this.room(roomId).collection("members").doc(input.user.uid);
      const memSnap = await tx.get(memberRef);
      this.usage.firestoreReads += 2;
      const invite = invSnap.exists ? (invSnap.data() as InviteRecord) : undefined;
      const bad = checkInvite(invite, input.now);
      if (bad || !invite) return bad ?? { ok: false, reason: "not_found" };
      const existing = memSnap.exists ? (memSnap.data() as MemberRecord) : undefined;
      if (existing?.status === "removed") return { ok: false, reason: "removed" };
      const repoCheck = checkRepo(room.repo, input.repo, input.allowRepoMismatch);
      if (repoCheck === "repo_mismatch") return { ok: false, reason: "repo_mismatch" };
      if (isActive(existing)) return { ok: true, room, member: existing, alreadyMember: true, repoCheck };
      const at = input.now.toISOString();
      const member: MemberRecord = {
        roomId,
        uid: input.user.uid,
        displayName: input.user.displayName,
        role: "member",
        status: "active",
        joinedAt: at,
        updatedAt: at,
      };
      tx.update(inviteRef, { uses: invite.uses + 1 });
      tx.set(memberRef, member);
      this.usage.firestoreWrites += 2;
      const ev = append((r) => systemEvent(r, "member.joined", member.uid, input.now, { displayName: member.displayName }), {
        actorUid: member.uid,
        action: "member.join",
        details: { inviteId: invite.inviteId, repoCheck, joinerRepo: input.repo?.remote ?? "" },
      });
      return { ok: true, room: { ...room, revision: ev.revision }, member, alreadyMember: false, repoCheck };
    });
  }

  async createSession(session: SessionRecord) {
    await this.inRoomTx(session.roomId, (tx, _room, append) => {
      tx.create(this.db.collection("sessionTokens").doc(session.tokenHash), session);
      this.usage.firestoreWrites++;
      append(
        (r) => systemEvent(r, "session.created", session.memberUid, new Date(session.createdAt), { sessionId: session.sessionId, label: session.label }),
        { actorUid: session.memberUid, action: "session.create", details: { sessionId: session.sessionId, client: session.client } },
      );
      return Promise.resolve();
    });
  }

  async getSessionByTokenHash(tokenHash: string) {
    const snap = await this.db.collection("sessionTokens").doc(tokenHash).get();
    this.usage.firestoreReads++;
    return snap.exists ? (snap.data() as SessionRecord) : undefined;
  }

  async getSession(roomId: string, sessionId: string) {
    const q = await this.db.collection("sessionTokens").where("roomId", "==", roomId).where("sessionId", "==", sessionId).limit(1).get();
    this.usage.firestoreReads++;
    return q.docs[0] ? (q.docs[0].data() as SessionRecord) : undefined;
  }

  async listSessions(roomId: string, now: Date) {
    const q = await this.db.collection("sessionTokens").where("roomId", "==", roomId).get();
    this.usage.firestoreReads += Math.max(1, q.size);
    return q.docs
      .map((d) => d.data() as SessionRecord)
      .filter((s) => !s.revokedAt && Date.parse(s.expiresAt) > now.getTime());
  }

  private revokeInTx(tx: Transaction, ref: DocumentReference, rec: SessionRecord, actorUid: string, now: Date, append: (make: (rev: number) => StoredEvent, audit?: Omit<AuditRecord, "at">) => StoredEvent) {
    tx.update(ref, { revokedAt: now.toISOString() });
    this.usage.firestoreWrites++;
    append((r) => systemEvent(r, "session.revoked", actorUid, now, { sessionId: rec.sessionId }), {
      actorUid,
      action: "session.revoke",
      details: { sessionId: rec.sessionId, memberUid: rec.memberUid },
    });
  }

  async revokeSession(roomId: string, sessionId: string, actorUid: string, now: Date) {
    return this.inRoomTx(roomId, async (tx, _room, append) => {
      const q = await tx.get(this.db.collection("sessionTokens").where("roomId", "==", roomId).where("sessionId", "==", sessionId).limit(1));
      this.usage.firestoreReads++;
      const doc = q.docs[0];
      if (!doc) return false;
      const rec = doc.data() as SessionRecord;
      if (!rec.revokedAt) this.revokeInTx(tx, doc.ref, rec, actorUid, now, append);
      return true;
    });
  }

  async endMembership(roomId: string, uid: string, status: "left" | "removed", actorUid: string, now: Date) {
    return this.inRoomTx(roomId, async (tx, _room, append) => {
      const memberRef = this.room(roomId).collection("members").doc(uid);
      const memSnap = await tx.get(memberRef);
      const sessions = await tx.get(this.db.collection("sessionTokens").where("roomId", "==", roomId).where("memberUid", "==", uid));
      this.usage.firestoreReads += 1 + Math.max(1, sessions.size);
      const member = memSnap.exists ? (memSnap.data() as MemberRecord) : undefined;
      if (!isActive(member)) throw new NotFoundError("member");
      const revokedSessionIds: string[] = [];
      for (const d of sessions.docs) {
        const rec = d.data() as SessionRecord;
        if (rec.revokedAt) continue;
        this.revokeInTx(tx, d.ref, rec, actorUid, now, append);
        revokedSessionIds.push(rec.sessionId);
      }
      tx.update(memberRef, { status, updatedAt: now.toISOString() });
      this.usage.firestoreWrites++;
      append((r) => systemEvent(r, status === "left" ? "member.left" : "member.removed", actorUid, now, { uid }), {
        actorUid,
        action: status === "left" ? "member.leave" : "member.remove",
        details: { uid },
      });
      return { revokedSessionIds };
    });
  }

  async postItem(roomId: string, author: Identity, req: PostItemRequest, now: Date): Promise<PostItemResponse> {
    const fp = itemFingerprint(req);
    let duplicateOf: number | undefined;
    const out = await this.inRoomTx(roomId, async (tx, room, append) => {
      const reqRef = this.room(roomId).collection("requests").doc(requestKey(author.memberId, req.requestId));
      const prior = await tx.get(reqRef);
      this.usage.firestoreReads++;
      if (prior.exists) {
        const p = prior.data() as { fingerprint: string; revision: number };
        if (p.fingerprint !== fp) throw new RequestIdConflictError();
        duplicateOf = p.revision;
        return { revision: room.revision };
      }
      const ev = append((r) => buildItemEvent(r, randomUUID(), author, req, now));
      tx.set(reqRef, { fingerprint: fp, revision: ev.revision });
      this.usage.firestoreWrites++;
      return { revision: ev.revision, item: ev.item };
    });
    if (duplicateOf !== undefined) {
      const snap = await this.room(roomId).collection("events").doc(padRevision(duplicateOf)).get();
      this.usage.firestoreReads++;
      const ev = snap.data() as StoredEvent | undefined;
      if (!ev?.item) throw new NotFoundError("item");
      return { item: ev.item, revision: out.revision, duplicate: true };
    }
    if (!out.item) throw new Error("item event without item");
    return { item: out.item, revision: out.revision, duplicate: false };
  }

  // ---- shared memory -----------------------------------------------------------
  // rooms/{id}/memory/brief                    current brief
  // rooms/{id}/decisions/{DEC-n}               latest version of each decision
  // rooms/{id}/decisions/{DEC-n}/versions/{v}  every version (never deleted)
  // rooms/{id}.decisionCount                   allocates the next DEC number atomically

  async getMemory(roomId: string): Promise<MemoryState> {
    const room = this.room(roomId);
    const [briefSnap, decs, revision] = await Promise.all([room.collection("memory").doc("brief").get(), room.collection("decisions").get(), this.getRevision(roomId)]);
    this.usage.firestoreReads += 1 + Math.max(1, decs.size);
    return {
      revision,
      brief: briefSnap.exists ? (briefSnap.data() as Brief) : null,
      decisions: decs.docs.map((d) => d.data() as Decision).sort((a, b) => a.id.localeCompare(b.id)),
    };
  }

  async putBrief(roomId: string, author: Author, req: PutBriefRequest, now: Date): Promise<PutBriefResponse> {
    const fp = briefFingerprint(req);
    return this.inRoomTx(roomId, async (tx, room, append) => {
      const ref = this.room(roomId);
      const reqRef = ref.collection("requests").doc(requestKey(author.memberId, req.requestId));
      const briefRef = ref.collection("memory").doc("brief");
      const [prior, cur] = await Promise.all([tx.get(reqRef), tx.get(briefRef)]);
      this.usage.firestoreReads += 2;
      if (prior.exists) {
        const p = prior.data() as { fingerprint: string; brief?: Brief };
        if (p.fingerprint !== fp || !p.brief) throw new RequestIdConflictError();
        return { brief: p.brief, revision: room.revision, duplicate: true };
      }
      const current = cur.exists ? (cur.data() as Brief) : undefined;
      checkBase("The project brief", current?.version ?? 0, req.baseVersion);
      const brief: Brief = { text: req.text, version: (current?.version ?? 0) + 1, updatedAt: now.toISOString(), updatedBy: author };
      const ev = append((r) => briefEvent(brief, r), { actorUid: author.memberId, action: "memory.brief", details: { version: brief.version } });
      tx.set(briefRef, brief);
      tx.set(reqRef, { fingerprint: fp, revision: ev.revision, brief });
      this.usage.firestoreWrites += 2;
      return { brief, revision: ev.revision, duplicate: false };
    });
  }

  async putDecision(roomId: string, author: Author, req: PutDecisionRequest, now: Date): Promise<PutDecisionResponse> {
    const fp = decisionFingerprint(req);
    return this.inRoomTx(roomId, async (tx, room, append) => {
      const ref = this.room(roomId);
      const reqRef = ref.collection("requests").doc(requestKey(author.memberId, req.requestId));
      const decRef = req.id ? ref.collection("decisions").doc(req.id) : undefined;
      const [prior, cur] = await Promise.all([tx.get(reqRef), decRef ? tx.get(decRef) : Promise.resolve(undefined)]);
      this.usage.firestoreReads += decRef ? 2 : 1;
      if (prior.exists) {
        const p = prior.data() as { fingerprint: string; decision?: Decision };
        if (p.fingerprint !== fp || !p.decision) throw new RequestIdConflictError();
        return { decision: p.decision, revision: room.revision, duplicate: true };
      }
      let id: string;
      let prev: Decision | undefined;
      const count = (room as RoomRecord & { decisionCount?: number }).decisionCount ?? 0;
      if (req.id) {
        if (!cur?.exists) throw new NotFoundError("decision");
        prev = cur.data() as Decision;
        checkBase(`Decision ${req.id}`, prev.version, req.baseVersion ?? 0);
        id = req.id;
      } else {
        id = decisionIdFor(count + 1);
        tx.update(ref, { decisionCount: count + 1 });
        this.usage.firestoreWrites++;
      }
      const decision = buildDecision(id, prev, req, author, now, room.revision + 1);
      append(() => decisionEvent(decision, randomUUID()), {
        actorUid: author.memberId,
        action: prev ? "decision.update" : "decision.create",
        details: { id, version: decision.version, status: decision.status },
      });
      const latest = ref.collection("decisions").doc(id);
      tx.set(latest, decision);
      tx.set(latest.collection("versions").doc(String(decision.version).padStart(6, "0")), decision);
      tx.set(reqRef, { fingerprint: fp, revision: decision.revision, decision });
      this.usage.firestoreWrites += 3;
      return { decision, revision: decision.revision, duplicate: false };
    });
  }

  // ---- planning ------------------------------------------------------------------
  // rooms/{id}/planning/state  { json }  the whole plan, as JSON text (specs may hold nested
  // arrays, which Firestore cannot store natively). Changed only inside inRoomTx.

  async getPlanning(roomId: string): Promise<{ state: PlanningState; revision: number }> {
    const [snap, revision] = await Promise.all([this.room(roomId).collection("planning").doc("state").get(), this.getRevision(roomId)]);
    this.usage.firestoreReads++;
    const json = snap.exists ? (snap.data() as { json?: string }).json : undefined;
    return { state: json ? (JSON.parse(json) as PlanningState) : emptyPlanning(), revision };
  }

  async applyPlanning(roomId: string, actor: Actor, req: { requestId: string; op: PlanningOp }, now: Date): Promise<PlanningOpResponse> {
    const fp = planningFingerprint(req.op);
    return this.inRoomTx(roomId, async (tx, room, append) => {
      const ref = this.room(roomId);
      const reqRef = ref.collection("requests").doc(requestKey(actor.author.memberId, req.requestId));
      const stateRef = ref.collection("planning").doc("state");
      const [prior, cur] = await Promise.all([tx.get(reqRef), tx.get(stateRef)]);
      this.usage.firestoreReads += 2;
      if (prior.exists) {
        const p = prior.data() as { fingerprint: string; summary?: string; data?: Record<string, unknown> };
        if (p.fingerprint !== fp || p.summary === undefined) throw new RequestIdConflictError();
        return { revision: room.revision, duplicate: true, summary: p.summary, result: p.data ?? {} };
      }
      const json = cur.exists ? (cur.data() as { json?: string }).json : undefined;
      const state = json ? (JSON.parse(json) as PlanningState) : emptyPlanning();
      const out = applyPlanningOp(state, req.op, actor, now);
      const ev = append((r) => planningEvent(r, actor.author, now, out.data), { actorUid: actor.author.memberId, action: `planning.${req.op.op}`, details: out.data });
      tx.set(stateRef, { json: JSON.stringify(out.state), updatedAt: now.toISOString() });
      tx.set(reqRef, { fingerprint: fp, revision: ev.revision, summary: out.summary, data: out.data });
      this.usage.firestoreWrites += 2;
      return { revision: ev.revision, duplicate: false, summary: out.summary, result: out.result };
    });
  }

  async decisionHistory(roomId: string, id: string): Promise<Decision[]> {
    const q = await this.room(roomId).collection("decisions").doc(id).collection("versions").orderBy("version").get();
    this.usage.firestoreReads += Math.max(1, q.size);
    return q.docs.map((d) => d.data() as Decision);
  }

  async listItems(roomId: string, query: ListItemsQuery): Promise<ListItemsResponse> {
    const events = this.room(roomId).collection("events");
    const base = query.kind ? events.where("type", "==", query.kind) : events.where("feed", "==", "item");
    const [q, revision] = await Promise.all([
      base.where("revision", ">", query.sinceRevision).orderBy("revision").limit(query.limit + 1).get(),
      this.getRevision(roomId),
    ]);
    this.usage.firestoreReads += Math.max(1, q.size);
    const docs = q.docs.slice(0, query.limit).map((d) => d.data() as StoredEvent);
    return { items: docs.flatMap((e) => (e.item ? [e.item] : [])), revision, hasMore: q.size > query.limit };
  }

  async listEvents(roomId: string, sinceRevision: number, limit: number) {
    const [q, revision] = await Promise.all([
      this.room(roomId).collection("events").where("revision", ">", sinceRevision).orderBy("revision").limit(limit + 1).get(),
      this.getRevision(roomId),
    ]);
    this.usage.firestoreReads += Math.max(1, q.size);
    const events = q.docs.slice(0, limit).map((d) => d.data() as StoredEvent);
    return { events, revision, hasMore: q.size > limit };
  }

  async getRevision(roomId: string) {
    return (await this.getRoom(roomId))?.revision ?? 0;
  }

  async listAudit(roomId: string, limit: number) {
    const q = await this.room(roomId).collection("audit").orderBy("at", "desc").limit(limit).get();
    this.usage.firestoreReads += Math.max(1, q.size);
    return q.docs.map((d) => d.data() as AuditRecord).reverse();
  }

  async setPresence(roomId: string, sessionId: string, presence: PresenceRecord) {
    await this.rtdb.ref(`presence/${roomId}/${sessionId}`).set(presence);
    this.usage.rtdbWrites++;
  }

  async getPresence(roomId: string) {
    const snap = await this.rtdb.ref(`presence/${roomId}`).get();
    this.usage.rtdbReads++;
    return (snap.val() as Record<string, PresenceRecord> | null) ?? {};
  }

  onEvent(listener: EventListener) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async close() {
    this.listeners.clear();
    this.rtdb.goOffline();
    await deleteApp(this.app);
  }
}
