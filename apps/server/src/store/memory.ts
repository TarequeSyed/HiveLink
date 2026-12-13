import { randomUUID } from "node:crypto";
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
  decisionEvent,
  decisionFingerprint,
  decisionIdFor,
  checkInvite,
  checkRepo,
  isActive,
  itemFingerprint,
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

interface RoomState {
  room: RoomRecord;
  members: Map<string, MemberRecord>;
  events: StoredEvent[];
  requests: Map<string, { fingerprint: string; revision: number }>;
  audit: AuditRecord[];
  presence: Map<string, PresenceRecord>;
  brief: Brief | null;
  /** All versions of each decision, oldest first. */
  decisions: Map<string, Decision[]>;
  /** Stored results of memory mutations, for idempotent retries. */
  memoryResults: Map<string, { fingerprint: string; result: { brief?: Brief; decision?: Decision } }>;
  planning: PlanningState;
  planningResults: Map<string, { fingerprint: string; summary: string; data: Record<string, unknown> }>;
}

const clone = <T>(v: T): T => structuredClone(v);

/**
 * In-memory Store. Every mutation runs synchronously between awaits, so it is
 * atomic within one process. Data is lost when the process exits.
 */
export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  private readonly rooms = new Map<string, RoomState>();
  private readonly invites = new Map<string, InviteRecord>(); // codeHash -> invite
  private readonly sessions = new Map<string, SessionRecord>(); // tokenHash -> session
  private readonly listeners = new Set<EventListener>();
  private readonly newId: () => string;

  /** `newId` is injectable so a journal replay reproduces identical item ids. */
  constructor(opts: { newId?: () => string } = {}) {
    this.newId = opts.newId ?? randomUUID;
  }

  private state(roomId: string): RoomState {
    const s = this.rooms.get(roomId);
    if (!s) throw new NotFoundError("room");
    return s;
  }

  /** Appends an event at the next revision and notifies listeners. Synchronous. */
  private append(s: RoomState, make: (revision: number) => StoredEvent, audit?: Omit<AuditRecord, "at"> & { at?: string }): StoredEvent {
    const revision = s.room.revision + 1;
    const ev = make(revision);
    s.room.revision = revision;
    s.events.push(ev);
    if (audit) s.audit.push({ at: audit.at ?? ev.at, actorUid: audit.actorUid, action: audit.action, details: audit.details });
    queueMicrotask(() => {
      for (const l of this.listeners) l(s.room.roomId, clone(ev));
    });
    return ev;
  }

  createRoom(input: { roomId: string; name: string; owner: UserRef; repo?: RepoIdentity; now: Date }) {
    const existing = this.rooms.get(input.roomId);
    if (existing) return Promise.resolve({ room: clone(existing.room), created: false });
    const at = input.now.toISOString();
    const room: RoomRecord = {
      roomId: input.roomId,
      name: input.name,
      ownerUid: input.owner.uid,
      ...(input.repo ? { repo: input.repo } : {}),
      createdAt: at,
      revision: 0,
    };
    const s: RoomState = {
      room,
      members: new Map(),
      events: [],
      requests: new Map(),
      audit: [],
      presence: new Map(),
      brief: null,
      decisions: new Map(),
      memoryResults: new Map(),
      planning: emptyPlanning(),
      planningResults: new Map(),
    };
    s.members.set(input.owner.uid, {
      roomId: room.roomId,
      uid: input.owner.uid,
      displayName: input.owner.displayName,
      role: "leader",
      status: "active",
      joinedAt: at,
      updatedAt: at,
    });
    this.rooms.set(room.roomId, s);
    this.append(s, (r) => systemEvent(r, "room.created", input.owner.uid, input.now, { name: input.name }), {
      actorUid: input.owner.uid,
      action: "room.create",
      details: { name: input.name, repo: input.repo?.remote ?? "" },
    });
    return Promise.resolve({ room: clone(room), created: true });
  }

  getRoom(roomId: string) {
    const s = this.rooms.get(roomId);
    return Promise.resolve(s ? clone(s.room) : undefined);
  }

  listRoomsForUser(uid: string) {
    const out: { room: RoomRecord; member: MemberRecord }[] = [];
    for (const s of this.rooms.values()) {
      const m = s.members.get(uid);
      if (isActive(m)) out.push({ room: clone(s.room), member: clone(m) });
    }
    return Promise.resolve(out);
  }

  getMember(roomId: string, uid: string) {
    const m = this.rooms.get(roomId)?.members.get(uid);
    return Promise.resolve(m ? clone(m) : undefined);
  }

  listMembers(roomId: string) {
    return Promise.resolve([...this.state(roomId).members.values()].map(clone));
  }

  createInvite(invite: InviteRecord) {
    const s = this.state(invite.roomId);
    this.invites.set(invite.codeHash, clone(invite));
    this.append(s, (r) => systemEvent(r, "invite.created", invite.createdBy, new Date(invite.createdAt), { inviteId: invite.inviteId }), {
      actorUid: invite.createdBy,
      action: "invite.create",
      details: { inviteId: invite.inviteId, expiresAt: invite.expiresAt, maxUses: invite.maxUses },
    });
    return Promise.resolve();
  }

  listInvites(roomId: string) {
    return Promise.resolve([...this.invites.values()].filter((i) => i.roomId === roomId).map(clone));
  }

  revokeInvite(roomId: string, inviteId: string, actorUid: string, now: Date) {
    const inv = [...this.invites.values()].find((i) => i.roomId === roomId && i.inviteId === inviteId);
    if (!inv) return Promise.resolve(false);
    if (!inv.revoked) {
      inv.revoked = true;
      this.append(this.state(roomId), (r) => systemEvent(r, "invite.revoked", actorUid, now, { inviteId }), {
        actorUid,
        action: "invite.revoke",
        details: { inviteId },
      });
    }
    return Promise.resolve(true);
  }

  peekInvite(codeHash: string, now: Date) {
    return Promise.resolve(checkInvite(this.invites.get(codeHash), now) === undefined);
  }

  redeemInvite(input: { codeHash: string; user: UserRef; repo?: RepoIdentity; allowRepoMismatch: boolean; now: Date }): Promise<RedeemResult> {
    const invite = this.invites.get(input.codeHash);
    const bad = checkInvite(invite, input.now);
    if (bad || !invite) return Promise.resolve(bad ?? { ok: false, reason: "not_found" });
    const s = this.state(invite.roomId);
    const existing = s.members.get(input.user.uid);
    if (existing?.status === "removed") return Promise.resolve({ ok: false, reason: "removed" });
    const repoCheck = checkRepo(s.room.repo, input.repo, input.allowRepoMismatch);
    if (repoCheck === "repo_mismatch") return Promise.resolve({ ok: false, reason: "repo_mismatch" });
    if (isActive(existing)) {
      return Promise.resolve({ ok: true, room: clone(s.room), member: clone(existing), alreadyMember: true, repoCheck });
    }
    const at = input.now.toISOString();
    invite.uses += 1;
    const member: MemberRecord = {
      roomId: s.room.roomId,
      uid: input.user.uid,
      displayName: input.user.displayName,
      role: "member",
      status: "active",
      joinedAt: at,
      updatedAt: at,
    };
    s.members.set(member.uid, member);
    this.append(s, (r) => systemEvent(r, "member.joined", member.uid, input.now, { displayName: member.displayName }), {
      actorUid: member.uid,
      action: "member.join",
      details: { inviteId: invite.inviteId, repoCheck, joinerRepo: input.repo?.remote ?? "" },
    });
    return Promise.resolve({ ok: true, room: clone(s.room), member: clone(member), alreadyMember: false, repoCheck });
  }

  createSession(session: SessionRecord) {
    const s = this.state(session.roomId);
    this.sessions.set(session.tokenHash, clone(session));
    this.append(
      s,
      (r) => ({ ...systemEvent(r, "session.created", session.memberUid, new Date(session.createdAt), { sessionId: session.sessionId, label: session.label }) }),
      { actorUid: session.memberUid, action: "session.create", details: { sessionId: session.sessionId, client: session.client } },
    );
    return Promise.resolve();
  }

  getSessionByTokenHash(tokenHash: string) {
    const v = this.sessions.get(tokenHash);
    return Promise.resolve(v ? clone(v) : undefined);
  }

  getSession(roomId: string, sessionId: string) {
    const v = [...this.sessions.values()].find((x) => x.roomId === roomId && x.sessionId === sessionId);
    return Promise.resolve(v ? clone(v) : undefined);
  }

  listSessions(roomId: string, now: Date) {
    return Promise.resolve(
      [...this.sessions.values()]
        .filter((x) => x.roomId === roomId && !x.revokedAt && Date.parse(x.expiresAt) > now.getTime())
        .map(clone),
    );
  }

  private revokeOne(s: RoomState, rec: SessionRecord, actorUid: string, now: Date) {
    rec.revokedAt = now.toISOString();
    this.append(s, (r) => systemEvent(r, "session.revoked", actorUid, now, { sessionId: rec.sessionId }), {
      actorUid,
      action: "session.revoke",
      details: { sessionId: rec.sessionId, memberUid: rec.memberUid },
    });
  }

  revokeSession(roomId: string, sessionId: string, actorUid: string, now: Date) {
    const rec = [...this.sessions.values()].find((x) => x.roomId === roomId && x.sessionId === sessionId);
    if (!rec) return Promise.resolve(false);
    if (!rec.revokedAt) this.revokeOne(this.state(roomId), rec, actorUid, now);
    return Promise.resolve(true);
  }

  endMembership(roomId: string, uid: string, status: "left" | "removed", actorUid: string, now: Date) {
    const s = this.state(roomId);
    const m = s.members.get(uid);
    if (!isActive(m)) return Promise.reject(new NotFoundError("member"));
    const revokedSessionIds: string[] = [];
    for (const rec of this.sessions.values()) {
      if (rec.roomId === roomId && rec.memberUid === uid && !rec.revokedAt) {
        this.revokeOne(s, rec, actorUid, now);
        revokedSessionIds.push(rec.sessionId);
      }
    }
    m.status = status;
    m.updatedAt = now.toISOString();
    this.append(s, (r) => systemEvent(r, status === "left" ? "member.left" : "member.removed", actorUid, now, { uid }), {
      actorUid,
      action: status === "left" ? "member.leave" : "member.remove",
      details: { uid },
    });
    return Promise.resolve({ revokedSessionIds });
  }

  postItem(roomId: string, author: Identity, req: PostItemRequest, now: Date): Promise<PostItemResponse> {
    const s = this.state(roomId);
    const key = requestKey(author.memberId, req.requestId);
    const fp = itemFingerprint(req);
    const prior = s.requests.get(key);
    if (prior) {
      if (prior.fingerprint !== fp) return Promise.reject(new RequestIdConflictError());
      const ev = s.events.find((e) => e.revision === prior.revision);
      if (!ev?.item) return Promise.reject(new NotFoundError("item"));
      return Promise.resolve({ item: clone(ev.item), revision: s.room.revision, duplicate: true });
    }
    const ev = this.append(s, (r) => buildItemEvent(r, this.newId(), author, req, now));
    s.requests.set(key, { fingerprint: fp, revision: ev.revision });
    if (!ev.item) return Promise.reject(new Error("item event without item"));
    return Promise.resolve({ item: clone(ev.item), revision: s.room.revision, duplicate: false });
  }

  listItems(roomId: string, query: ListItemsQuery): Promise<ListItemsResponse> {
    const s = this.state(roomId);
    const matching = s.events.filter(
      (e) => e.feed === "item" && e.revision > query.sinceRevision && (!query.kind || e.type === query.kind),
    );
    const page = matching.slice(0, query.limit);
    return Promise.resolve({
      items: page.flatMap((e) => (e.item ? [clone(e.item)] : [])),
      revision: s.room.revision,
      hasMore: matching.length > page.length,
    });
  }

  getMemory(roomId: string): Promise<MemoryState> {
    const s = this.state(roomId);
    const decisions = [...s.decisions.values()].map((v) => clone(v[v.length - 1]!)).sort((a, b) => a.id.localeCompare(b.id));
    return Promise.resolve({ revision: s.room.revision, brief: s.brief ? clone(s.brief) : null, decisions });
  }

  putBrief(roomId: string, author: Author, req: PutBriefRequest, now: Date): Promise<PutBriefResponse> {
    const s = this.state(roomId);
    const key = requestKey(author.memberId, req.requestId);
    const fp = briefFingerprint(req);
    const prior = s.memoryResults.get(key);
    if (prior) {
      if (prior.fingerprint !== fp || !prior.result.brief) return Promise.reject(new RequestIdConflictError());
      return Promise.resolve({ brief: clone(prior.result.brief), revision: s.room.revision, duplicate: true });
    }
    try {
      checkBase("The project brief", s.brief?.version ?? 0, req.baseVersion);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const revision = s.room.revision + 1;
    const brief: Brief = { text: req.text, version: (s.brief?.version ?? 0) + 1, updatedAt: now.toISOString(), updatedBy: author };
    this.append(s, () => briefEvent(brief, revision), { actorUid: author.memberId, action: "memory.brief", details: { version: brief.version } });
    s.brief = brief;
    s.memoryResults.set(key, { fingerprint: fp, result: { brief } });
    return Promise.resolve({ brief: clone(brief), revision: s.room.revision, duplicate: false });
  }

  putDecision(roomId: string, author: Author, req: PutDecisionRequest, now: Date): Promise<PutDecisionResponse> {
    const s = this.state(roomId);
    const key = requestKey(author.memberId, req.requestId);
    const fp = decisionFingerprint(req);
    const prior = s.memoryResults.get(key);
    if (prior) {
      if (prior.fingerprint !== fp || !prior.result.decision) return Promise.reject(new RequestIdConflictError());
      return Promise.resolve({ decision: clone(prior.result.decision), revision: s.room.revision, duplicate: true });
    }
    let id: string;
    let prev: Decision | undefined;
    if (req.id) {
      const versions = s.decisions.get(req.id);
      if (!versions) return Promise.reject(new NotFoundError("decision"));
      prev = versions[versions.length - 1];
      try {
        checkBase(`Decision ${req.id}`, prev!.version, req.baseVersion ?? 0);
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
      id = req.id;
    } else {
      id = decisionIdFor(s.decisions.size + 1);
    }
    const decision = buildDecision(id, prev, req, author, now, s.room.revision + 1);
    this.append(s, () => decisionEvent(decision, this.newId()), {
      actorUid: author.memberId,
      action: prev ? "decision.update" : "decision.create",
      details: { id, version: decision.version, status: decision.status },
    });
    s.decisions.set(id, [...(s.decisions.get(id) ?? []), decision]);
    s.memoryResults.set(key, { fingerprint: fp, result: { decision } });
    return Promise.resolve({ decision: clone(decision), revision: s.room.revision, duplicate: false });
  }

  decisionHistory(roomId: string, id: string) {
    return Promise.resolve((this.state(roomId).decisions.get(id) ?? []).map(clone));
  }

  getPlanning(roomId: string) {
    const s = this.state(roomId);
    return Promise.resolve({ state: clone(s.planning), revision: s.room.revision });
  }

  applyPlanning(roomId: string, actor: Actor, req: { requestId: string; op: PlanningOp }, now: Date): Promise<PlanningOpResponse> {
    try {
      const s = this.state(roomId);
      const key = requestKey(actor.author.memberId, req.requestId);
      const fp = planningFingerprint(req.op);
      const prior = s.planningResults.get(key);
      if (prior) {
        if (prior.fingerprint !== fp) throw new RequestIdConflictError();
        return Promise.resolve({ revision: s.room.revision, duplicate: true, summary: prior.summary, result: clone(prior.data) });
      }
      const out = applyPlanningOp(s.planning, req.op, actor, now);
      this.append(s, (r) => planningEvent(r, actor.author, now, out.data), { actorUid: actor.author.memberId, action: `planning.${req.op.op}`, details: out.data });
      s.planning = out.state;
      s.planningResults.set(key, { fingerprint: fp, summary: out.summary, data: out.data });
      return Promise.resolve({ revision: s.room.revision, duplicate: false, summary: out.summary, result: clone(out.result) });
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  listEvents(roomId: string, sinceRevision: number, limit: number) {
    const s = this.state(roomId);
    const matching = s.events.filter((e) => e.revision > sinceRevision);
    const page = matching.slice(0, limit);
    return Promise.resolve({ events: page.map(clone), revision: s.room.revision, hasMore: matching.length > page.length });
  }

  getRevision(roomId: string) {
    return Promise.resolve(this.rooms.get(roomId)?.room.revision ?? 0);
  }

  listAudit(roomId: string, limit: number) {
    return Promise.resolve(this.state(roomId).audit.slice(-limit).map(clone));
  }

  setPresence(roomId: string, sessionId: string, presence: PresenceRecord) {
    this.rooms.get(roomId)?.presence.set(sessionId, clone(presence));
    return Promise.resolve();
  }

  getPresence(roomId: string) {
    const p = this.rooms.get(roomId)?.presence ?? new Map<string, PresenceRecord>();
    return Promise.resolve(Object.fromEntries([...p.entries()].map(([k, v]) => [k, clone(v)])));
  }

  onEvent(listener: EventListener) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  close() {
    this.listeners.clear();
    return Promise.resolve();
  }
}
