import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { z, ZodError } from "zod";
import {
  CreateAccountRequestSchema,
  CreateInviteRequestSchema,
  CreateRoomRequestSchema,
  CreateSessionRequestSchema,
  DecisionIdSchema,
  PutBriefRequestSchema,
  PutDecisionRequestSchema,
  HeartbeatRequestSchema,
  JoinRequestSchema,
  LIMITS,
  ListItemsQuerySchema,
  PlanningOpRequestSchema,
  PostItemRequestSchema,
  PROTOCOL_VERSION,
  redactSecrets,
  type AccountCreated,
  type ErrorBody,
  type ErrorCode,
  type Identity,
  type InviteCreated,
  type InviteInfo,
  type JoinResponse,
  type RoomDetail,
  type RoomStatus,
  type RoomSummary,
  type ServerConfig,
  type SessionCreated,
  type StreamEvent,
} from "@hivelink/protocol";
import { hashSecret, newId, newInviteCode, newSessionToken, roomIdFor } from "./credentials.js";
import type { IdentityVerifier, VerifiedUser } from "./identity.js";
import type { LocalAccountVerifier } from "./local-accounts.js";
import type { ServerIdentity } from "./server-identity.js";
import { presenceOf, PRESENCE_STALE_MS } from "./presence.js";
import { MemoryStore } from "./store/memory.js";
import { PlanningError, planningView, type Actor } from "./planning/rules.js";
import { isActive } from "./store/rules.js";
import { NotFoundError, RequestIdConflictError, StaleVersionError, type SessionRecord, type Store, type StoredEvent } from "./store/types.js";

type Principal = { kind: "user"; user: VerifiedUser } | { kind: "session"; session: SessionRecord };

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export interface ServerOptions {
  identity: IdentityVerifier;
  store?: Store;
  /** Injectable clock for expiry tests. */
  now?: () => Date;
  rateLimitMax?: number;
  rateLimitWindow?: string;
  /** Join attempts per IP per minute (invite brute-force protection). */
  joinRateLimitMax?: number;
  /** How long a validated session token is cached in memory. Revocation through this server is immediate. */
  sessionCacheTtlMs?: number;
  sessionTtlDays?: number;
  presenceStaleMs?: number;
  logger?: boolean;
  logStream?: { write(msg: string): void };
  /** Host mode: enables POST /v1/accounts (account creation gated by a valid invite). */
  accounts?: LocalAccountVerifier;
  /** Proxies whose X-Forwarded-For is trusted, e.g. a local tunnel client on loopback. */
  trustProxy?: string[];
  /** Host mode: the server's signing identity (publishes serverId, answers /v1/identity challenges). */
  serverIdentity?: ServerIdentity;
  /** Host mode with Google sign-in: the host's uid, published so clients can find the host's registry entry. */
  hostUid?: string;
}

const STATUS_FOR: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  STALE_REVISION: 409,
  CONFLICT: 409,
  REPO_MISMATCH: 409,
  RATE_LIMITED: 429,
  OFFLINE: 503,
  INTERNAL: 500,
};

class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const fail = (code: ErrorCode, message: string): never => {
  throw new ApiError(code, message);
};

function send(reply: FastifyReply, code: ErrorCode, message: string, revision?: number) {
  const body: ErrorBody = { code, message, ...(revision !== undefined ? { revision } : {}) };
  return reply.status(STATUS_FOR[code]).send(body);
}

const RoomParams = z.object({ roomId: z.string().min(1).max(100) });
const SINCE = z.object({
  sinceRevision: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageMax).default(LIMITS.pageDefault),
});

/** Masks secret-looking strings anywhere in a JSON value (planning ops carry free text and specs). */
function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redactSecrets(v) as T;
  if (Array.isArray(v)) return v.map(redactDeep) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)])) as T;
  return v;
}

function toWire(ev: StoredEvent): StreamEvent {
  return {
    revision: ev.revision,
    type: ev.type,
    at: ev.at,
    actorUid: ev.actorUid,
    ...(ev.actorSessionId ? { actorSessionId: ev.actorSessionId } : {}),
    data: ev.data,
    ...(ev.item ? { item: ev.item } : {}),
  };
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const store = opts.store ?? new MemoryStore();
  const now = opts.now ?? (() => new Date());
  const cacheTtl = opts.sessionCacheTtlMs ?? 30_000;
  const sessionTtlMs = (opts.sessionTtlDays ?? 30) * 86_400_000;
  const staleMs = opts.presenceStaleMs ?? PRESENCE_STALE_MS;
  const sessionCache = new Map<string, { rec: SessionRecord; at: number }>();
  const streams = new Map<string, Set<{ sessionId: string; socket: WebSocket }>>();

  const app = Fastify({
    bodyLimit: 64 * 1024,
    ...(opts.trustProxy ? { trustProxy: opts.trustProxy } : {}),
    logger: opts.logger
      ? {
          level: "info",
          redact: ["req.headers.authorization", "req.headers.cookie"],
          ...(opts.logStream ? { stream: opts.logStream } : {}),
        }
      : false,
  });

  await app.register(rateLimit, {
    global: true,
    max: opts.rateLimitMax ?? 300,
    timeWindow: opts.rateLimitWindow ?? "1 minute",
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      return auth ? `tok:${hashSecret(auth)}` : `ip:${req.ip}`;
    },
  });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (error instanceof ApiError) return send(reply, error.code, error.message);
    if (error instanceof ZodError) {
      return send(reply, "INVALID_INPUT", error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    if (error instanceof RequestIdConflictError) return send(reply, "CONFLICT", error.message);
    if (error instanceof StaleVersionError) {
      return reply.status(409).send({ code: "STALE_REVISION", message: error.message, currentVersion: error.currentVersion } satisfies ErrorBody);
    }
    if (error instanceof NotFoundError) return send(reply, "NOT_FOUND", error.message);
    if (error instanceof PlanningError) {
      if (error.code === "STALE_REVISION") {
        return reply.status(409).send({ code: "STALE_REVISION", message: error.message, ...(error.currentVersion !== undefined ? { currentVersion: error.currentVersion } : {}) } satisfies ErrorBody);
      }
      return send(reply, error.code, error.message);
    }
    if (error.statusCode === 429) return send(reply, "RATE_LIMITED", "Too many requests");
    if (error.statusCode === 413) return send(reply, "INVALID_INPUT", "Request body too large");
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) return send(reply, "INVALID_INPUT", "Malformed request");
    app.log.error({ err: error.message }, "unhandled error");
    return send(reply, "INTERNAL", "Internal error");
  });
  app.setNotFoundHandler((_req, reply) => send(reply, "NOT_FOUND", "Route not found"));

  // ---- authentication -------------------------------------------------------
  const PUBLIC = new Set(["/healthz", "/v1/config", "/join", "/v1/identity", ...(opts.accounts ? ["/v1/accounts"] : [])]);

  async function sessionFor(token: string): Promise<SessionRecord | undefined> {
    const hash = hashSecret(token);
    const cached = sessionCache.get(hash);
    let rec = cached && Date.now() - cached.at < cacheTtl ? cached.rec : undefined;
    if (!rec) {
      rec = await store.getSessionByTokenHash(hash);
      if (rec) sessionCache.set(hash, { rec, at: Date.now() });
    }
    if (!rec || rec.revokedAt || Date.parse(rec.expiresAt) <= now().getTime()) return undefined;
    return rec;
  }

  function invalidateSessions(roomId: string, sessionIds: string[]) {
    for (const [hash, v] of sessionCache) if (v.rec.roomId === roomId && sessionIds.includes(v.rec.sessionId)) sessionCache.delete(hash);
    const set = streams.get(roomId);
    for (const s of set ?? []) {
      if (sessionIds.includes(s.sessionId)) {
        s.socket.send(JSON.stringify({ type: "error", code: "UNAUTHENTICATED", message: "Session revoked" }));
        s.socket.close(4001, "session revoked");
      }
    }
  }

  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0] ?? "";
    if (PUBLIC.has(path)) return;
    const m = req.headers.authorization ? /^Bearer\s+(\S+)$/.exec(req.headers.authorization) : null;
    const token = m?.[1];
    if (token?.startsWith("hl_")) {
      const session = await sessionFor(token);
      if (session) req.principal = { kind: "session", session };
    } else if (token) {
      const user = await opts.identity.verify(token);
      if (user) req.principal = { kind: "user", user };
    }
    if (!req.principal) return send(reply, "UNAUTHENTICATED", "Missing, invalid, expired or revoked credential");
  });

  const userOf = (req: FastifyRequest): VerifiedUser => {
    const p = req.principal;
    return p?.kind === "user" ? p.user : fail("FORBIDDEN", "This action requires a signed-in user, not an agent session");
  };
  const sessionOf = (req: FastifyRequest): SessionRecord => {
    const p = req.principal;
    return p?.kind === "session" ? p.session : fail("FORBIDDEN", "This action requires an agent session credential");
  };
  /** Active membership or NOT_FOUND (never reveals whether another room exists). */
  async function memberOrHide(roomId: string, uid: string) {
    const m = await store.getMember(roomId, uid);
    return isActive(m) ? m : fail("NOT_FOUND", "Room not found");
  }
  async function leaderOrDeny(roomId: string, uid: string) {
    const m = await memberOrHide(roomId, uid);
    return m.role === "leader" ? m : fail("FORBIDDEN", "Only the room leader can do this");
  }
  const identityOf = (s: SessionRecord): Identity => ({ memberId: s.memberUid, displayName: s.displayName, sessionId: s.sessionId });

  // ---- public ---------------------------------------------------------------
  app.get("/healthz", () => ({ ok: true }));
  app.get("/v1/config", (): ServerConfig => ({
    protocolVersion: PROTOCOL_VERSION,
    authMode: opts.identity.mode,
    ...opts.identity.publicConfig(),
    ...(opts.serverIdentity ? { serverId: opts.serverIdentity.serverId } : {}),
    ...(opts.hostUid ? { hostUid: opts.hostUid } : {}),
  }));
  // Proof of possession: sign a client-chosen nonce with the key behind serverId.
  app.get("/v1/identity", (req) => {
    if (!opts.serverIdentity) return fail("NOT_FOUND", "This server has no signing identity");
    const { nonce } = z.object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/) }).parse(req.query);
    return opts.serverIdentity.prove(nonce);
  });

  // Someone opened a join link in a browser. The invite code is in the URL fragment and never reaches us.
  app.get("/join", (_req, reply) =>
    reply.type("text/plain; charset=utf-8").send("This is a HiveLink join link. Copy the whole link and run:\n\n  hivelink join \"<link>\"\n"),
  );

  if (opts.accounts) {
    const accounts = opts.accounts;
    app.post(
      "/v1/accounts",
      { config: { rateLimit: { max: opts.joinRateLimitMax ?? 10, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `acct:${req.ip}` } } },
      async (req, reply) => {
        const body = CreateAccountRequestSchema.parse(req.body);
        if (!(await store.peekInvite(hashSecret(body.code), now()))) fail("NOT_FOUND", "Invite code is invalid or has expired");
        const created: AccountCreated = accounts.createAccount(body.displayName);
        return reply.status(201).send(created);
      },
    );
  }

  // ---- human (signed-in user) routes ----------------------------------------
  app.post("/v1/rooms", async (req, reply) => {
    const user = userOf(req);
    const body = CreateRoomRequestSchema.parse(req.body);
    const { room, created } = await store.createRoom({
      roomId: roomIdFor(user.uid, body.requestId),
      name: body.name,
      owner: user,
      ...(body.repo ? { repo: body.repo } : {}),
      now: now(),
    });
    const summary: RoomSummary = { roomId: room.roomId, name: room.name, role: "leader", createdAt: room.createdAt, revision: room.revision, ...(room.repo ? { repo: room.repo } : {}) };
    return reply.status(created ? 201 : 200).send(summary);
  });

  app.get("/v1/rooms", async (req): Promise<{ rooms: RoomSummary[] }> => {
    const user = userOf(req);
    const rows = await store.listRoomsForUser(user.uid);
    return {
      rooms: rows.map(({ room, member }) => ({
        roomId: room.roomId,
        name: room.name,
        role: member.role,
        createdAt: room.createdAt,
        revision: room.revision,
        ...(room.repo ? { repo: room.repo } : {}),
      })),
    };
  });

  app.get("/v1/rooms/:roomId", async (req): Promise<RoomDetail> => {
    const { roomId } = RoomParams.parse(req.params);
    const p = req.principal;
    let uid: string;
    if (p?.kind === "session") {
      if (p.session.roomId !== roomId) fail("NOT_FOUND", "Room not found");
      uid = p.session.memberUid;
    } else uid = userOf(req).uid;
    const me = await memberOrHide(roomId, uid);
    const t = now();
    const [room, members, sessions, presence] = await Promise.all([
      store.getRoom(roomId),
      store.listMembers(roomId),
      store.listSessions(roomId, t),
      store.getPresence(roomId),
    ]);
    if (!room) return fail("NOT_FOUND", "Room not found");
    return {
      roomId,
      name: room.name,
      createdAt: room.createdAt,
      revision: room.revision,
      ...(room.repo ? { repo: room.repo } : {}),
      you: { uid, role: me.role },
      members: members.filter(isActive).map((m) => ({ uid: m.uid, displayName: m.displayName, role: m.role, joinedAt: m.joinedAt })),
      sessions: sessions.map((s) => {
        const pr = presence[s.sessionId];
        return {
          sessionId: s.sessionId,
          memberUid: s.memberUid,
          label: s.label,
          client: s.client,
          createdAt: s.createdAt,
          presence: presenceOf(pr, t.getTime(), staleMs),
          ...(pr ? { lastSeen: new Date(pr.lastSeenMs).toISOString() } : {}),
          ...(pr?.status ? { reportedStatus: pr.status } : {}),
        };
      }),
    };
  });

  app.post("/v1/rooms/:roomId/invites", async (req, reply) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    await leaderOrDeny(roomId, user.uid);
    const body = CreateInviteRequestSchema.parse(req.body ?? {});
    const t = now();
    const { code, normalized } = newInviteCode();
    const inviteId = newId("inv");
    const expiresAt = new Date(t.getTime() + body.ttlMinutes * 60_000).toISOString();
    await store.createInvite({
      inviteId,
      roomId,
      codeHash: hashSecret(normalized),
      createdBy: user.uid,
      createdAt: t.toISOString(),
      expiresAt,
      maxUses: body.maxUses,
      uses: 0,
      revoked: false,
    });
    const out: InviteCreated = { inviteId, code, expiresAt, maxUses: body.maxUses };
    return reply.status(201).send(out);
  });

  app.get("/v1/rooms/:roomId/invites", async (req): Promise<{ invites: InviteInfo[] }> => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    await leaderOrDeny(roomId, user.uid);
    const invites = await store.listInvites(roomId);
    return {
      invites: invites.map((i) => ({
        inviteId: i.inviteId,
        createdBy: i.createdBy,
        createdAt: i.createdAt,
        expiresAt: i.expiresAt,
        maxUses: i.maxUses,
        uses: i.uses,
        revoked: i.revoked,
      })),
    };
  });

  app.delete("/v1/rooms/:roomId/invites/:inviteId", async (req) => {
    const user = userOf(req);
    const { roomId, inviteId } = RoomParams.extend({ inviteId: z.string().min(1).max(64) }).parse(req.params);
    await leaderOrDeny(roomId, user.uid);
    if (!(await store.revokeInvite(roomId, inviteId, user.uid, now()))) fail("NOT_FOUND", "Invite not found");
    return { revoked: true };
  });

  app.post(
    "/v1/join",
    {
      config: {
        rateLimit: { max: opts.joinRateLimitMax ?? 10, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `join:${req.ip}` },
      },
    },
    async (req): Promise<JoinResponse> => {
      const user = userOf(req);
      const body = JoinRequestSchema.parse(req.body);
      const result = await store.redeemInvite({
        codeHash: hashSecret(body.code),
        user,
        ...(body.repo ? { repo: body.repo } : {}),
        allowRepoMismatch: body.allowRepoMismatch,
        now: now(),
      });
      if (!result.ok) {
        if (result.reason === "repo_mismatch") {
          fail("REPO_MISMATCH", "This invite is for a different repository. Join from a clone of the room's repository, or pass the explicit override for forks.");
        }
        if (result.reason === "removed") fail("FORBIDDEN", "You were removed from this room. Ask the leader to restore access.");
        // Unknown, expired, revoked and exhausted codes all look the same to the caller.
        app.log.info({ reason: result.reason }, "join rejected");
        fail("NOT_FOUND", "Invite code is invalid or has expired");
      }
      if (!result.ok) return fail("INTERNAL", "unreachable");
      return {
        roomId: result.room.roomId,
        roomName: result.room.name,
        role: result.member.role,
        repoCheck: result.repoCheck,
        alreadyMember: result.alreadyMember,
      };
    },
  );

  app.post("/v1/rooms/:roomId/sessions", async (req, reply) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    const member = await memberOrHide(roomId, user.uid);
    const body = CreateSessionRequestSchema.parse(req.body);
    const t = now();
    const token = newSessionToken();
    const rec: SessionRecord = {
      sessionId: newId("sess"),
      roomId,
      memberUid: user.uid,
      displayName: member.displayName,
      label: body.label,
      client: body.client,
      tokenHash: hashSecret(token),
      createdAt: t.toISOString(),
      expiresAt: new Date(t.getTime() + sessionTtlMs).toISOString(),
    };
    await store.createSession(rec);
    const out: SessionCreated = { sessionId: rec.sessionId, token, expiresAt: rec.expiresAt };
    return reply.status(201).send(out);
  });

  app.delete("/v1/rooms/:roomId/sessions/:sessionId", async (req) => {
    const { roomId, sessionId } = RoomParams.extend({ sessionId: z.string().min(1).max(64) }).parse(req.params);
    const p = req.principal;
    const actorUid = p?.kind === "session" ? p.session.memberUid : userOf(req).uid;
    if (p?.kind === "session" && (p.session.roomId !== roomId || p.session.sessionId !== sessionId)) {
      fail("FORBIDDEN", "An agent session can only revoke itself");
    }
    const actor = await memberOrHide(roomId, actorUid);
    const target = await store.getSession(roomId, sessionId);
    if (!target) return fail("NOT_FOUND", "Session not found");
    if (target.memberUid !== actorUid && actor.role !== "leader") fail("FORBIDDEN", "Only the leader can revoke another member's session");
    await store.revokeSession(roomId, sessionId, actorUid, now());
    invalidateSessions(roomId, [sessionId]);
    return { revoked: true };
  });

  app.post("/v1/rooms/:roomId/leave", async (req) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    const me = await memberOrHide(roomId, user.uid);
    if (me.role === "leader") {
      const leaders = (await store.listMembers(roomId)).filter((m) => isActive(m) && m.role === "leader");
      if (leaders.length <= 1) fail("CONFLICT", "The only leader cannot leave the room (leadership transfer is not implemented yet)");
    }
    const { revokedSessionIds } = await store.endMembership(roomId, user.uid, "left", user.uid, now());
    invalidateSessions(roomId, revokedSessionIds);
    return { left: true, revokedSessions: revokedSessionIds.length };
  });

  app.delete("/v1/rooms/:roomId/members/:uid", async (req) => {
    const user = userOf(req);
    const { roomId, uid } = RoomParams.extend({ uid: z.string().min(1).max(128) }).parse(req.params);
    await leaderOrDeny(roomId, user.uid);
    if (uid === user.uid) fail("INVALID_INPUT", "Use leave to remove yourself");
    await memberOrHide(roomId, uid).catch(() => fail("NOT_FOUND", "Member not found"));
    const { revokedSessionIds } = await store.endMembership(roomId, uid, "removed", user.uid, now());
    invalidateSessions(roomId, revokedSessionIds);
    return { removed: true, revokedSessions: revokedSessionIds.length };
  });

  app.get("/v1/rooms/:roomId/audit", async (req) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    await leaderOrDeny(roomId, user.uid);
    const { limit } = SINCE.parse(req.query);
    return { audit: await store.listAudit(roomId, limit) };
  });

  // ---- agent session routes -------------------------------------------------
  app.get("/v1/room/status", async (req): Promise<RoomStatus> => {
    const s = sessionOf(req);
    const room = await store.getRoom(s.roomId);
    if (!room) return fail("NOT_FOUND", "Room not found");
    return { roomId: room.roomId, roomName: room.name, revision: room.revision, identity: identityOf(s) };
  });

  app.post("/v1/items", async (req, reply) => {
    const s = sessionOf(req);
    const parsed = PostItemRequestSchema.parse(req.body);
    const clean = {
      ...parsed,
      body: redactSecrets(parsed.body),
      ...(parsed.title !== undefined ? { title: redactSecrets(parsed.title) } : {}),
    };
    if (clean.kind === "decision") {
      // A plain "decision" post becomes a structured shared-memory decision (version 1).
      const title = clean.title ?? clean.body.split("\n")[0]!.slice(0, 160);
      const r = await store.putDecision(s.roomId, identityOf(s), { requestId: clean.requestId, title, summary: clean.body.slice(0, 4000) }, now());
      const page = await store.listItems(s.roomId, { sinceRevision: r.decision.revision - 1, limit: 1, kind: "decision" });
      const item = page.items.find((i) => i.decisionId === r.decision.id && i.decisionVersion === r.decision.version);
      if (!item) return fail("INTERNAL", "decision item missing");
      return reply.status(r.duplicate ? 200 : 201).send({ item, revision: r.revision, duplicate: r.duplicate });
    }
    const result = await store.postItem(s.roomId, identityOf(s), clean, now());
    return reply.status(result.duplicate ? 200 : 201).send(result);
  });

  // ---- shared memory (agent session credential; identity and room come from it) ----
  app.get("/v1/memory", async (req) => {
    const s = sessionOf(req);
    return store.getMemory(s.roomId);
  });

  app.put("/v1/memory/brief", async (req, reply) => {
    const s = sessionOf(req);
    const body = PutBriefRequestSchema.parse(req.body);
    const r = await store.putBrief(s.roomId, identityOf(s), { ...body, text: redactSecrets(body.text) }, now());
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });

  app.post("/v1/memory/decisions", async (req, reply) => {
    const s = sessionOf(req);
    const body = PutDecisionRequestSchema.parse(req.body);
    const clean = {
      ...body,
      title: redactSecrets(body.title),
      summary: redactSecrets(body.summary),
      ...(body.rationale !== undefined ? { rationale: redactSecrets(body.rationale) } : {}),
    };
    const r = await store.putDecision(s.roomId, identityOf(s), clean, now());
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });

  app.get("/v1/memory/decisions/:id", async (req) => {
    const s = sessionOf(req);
    const { id } = z.object({ id: DecisionIdSchema }).parse(req.params);
    const versions = await store.decisionHistory(s.roomId, id);
    if (!versions.length) return fail("NOT_FOUND", "Decision not found");
    return { id, versions };
  });

  // ---- planning (Phase 4) ------------------------------------------------------
  // Agents use their session; people use /v1/rooms/:roomId/planning with their sign-in.
  // Only the second path can produce a human actor, so agents can never approve.
  async function planningRead(roomId: string) {
    const { state, revision } = await store.getPlanning(roomId);
    return { ...planningView(state, now()), revision };
  }
  async function planningWrite(roomId: string, actor: Actor, body: unknown, reply: FastifyReply) {
    const req = PlanningOpRequestSchema.parse(body);
    const r = await store.applyPlanning(roomId, actor, { requestId: req.requestId, op: redactDeep(req.op) }, now());
    return reply.status(r.duplicate ? 200 : 201).send(r);
  }

  app.get("/v1/planning", async (req) => planningRead(sessionOf(req).roomId));
  app.post("/v1/planning/ops", async (req, reply) => {
    const s = sessionOf(req);
    const m = await memberOrHide(s.roomId, s.memberUid);
    return planningWrite(s.roomId, { author: identityOf(s), role: m.role, human: false }, req.body, reply);
  });
  app.get("/v1/rooms/:roomId/planning", async (req) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    await memberOrHide(roomId, user.uid);
    return planningRead(roomId);
  });
  app.post("/v1/rooms/:roomId/planning/ops", async (req, reply) => {
    const user = userOf(req);
    const { roomId } = RoomParams.parse(req.params);
    const m = await memberOrHide(roomId, user.uid);
    return planningWrite(roomId, { author: { memberId: user.uid, displayName: m.displayName, sessionId: "human" }, role: m.role, human: true }, req.body, reply);
  });

  app.get("/v1/items", async (req) => {
    const s = sessionOf(req);
    return store.listItems(s.roomId, ListItemsQuerySchema.parse(req.query));
  });

  app.get("/v1/events", async (req) => {
    const s = sessionOf(req);
    const q = SINCE.parse(req.query);
    const page = await store.listEvents(s.roomId, q.sinceRevision, q.limit);
    return { events: page.events.map(toWire), revision: page.revision, hasMore: page.hasMore };
  });

  app.post("/v1/heartbeat", async (req) => {
    const s = sessionOf(req);
    const body = HeartbeatRequestSchema.parse(req.body ?? {});
    await store.setPresence(s.roomId, s.sessionId, { lastSeenMs: now().getTime(), connected: true, ...(body.status ? { status: body.status } : {}) });
    return { revision: await store.getRevision(s.roomId) };
  });

  // ---- event stream ---------------------------------------------------------
  // Single-process fan-out: events committed through this server instance are pushed to
  // connected sessions of the same room. Clients resume by revision after reconnecting.
  const unsubscribe = store.onEvent((roomId, ev) => {
    const set = streams.get(roomId);
    if (!set?.size) return;
    const msg = JSON.stringify({ type: "event", event: toWire(ev) });
    for (const s of set) if (s.socket.readyState === s.socket.OPEN) s.socket.send(msg);
  });
  app.addHook("onClose", () => unsubscribe());

  app.get("/v1/stream", { websocket: true }, (socket, req) => {
    const p = req.principal;
    if (p?.kind !== "session") {
      socket.send(JSON.stringify({ type: "error", code: "FORBIDDEN", message: "Agent session credential required" }));
      socket.close(4003, "forbidden");
      return;
    }
    const s = p.session;
    const since = SINCE.parse(req.query).sinceRevision;
    const buffered: string[] = [];
    let replaying = true;
    const original = socket.send.bind(socket);
    // Buffer live events until the replay has caught up, so nothing is lost or duplicated.
    const live = {
      sessionId: s.sessionId,
      socket: {
        get readyState() {
          return socket.readyState;
        },
        OPEN: socket.OPEN,
        send: (m: string) => (replaying ? buffered.push(m) : original(m)),
        close: (c: number, r: string) => socket.close(c, r),
      } as unknown as WebSocket,
    };
    const set = streams.get(s.roomId) ?? new Set();
    streams.set(s.roomId, set);
    set.add(live);

    const touch = (connected: boolean, status?: string) =>
      store
        .setPresence(s.roomId, s.sessionId, { lastSeenMs: now().getTime(), connected, ...(status ? { status } : {}) })
        .catch((e: unknown) => app.log.warn({ err: e instanceof Error ? e.message : "?" }, "presence write failed"));

    void touch(true);
    socket.on("message", (raw: Buffer) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      const hb = z.object({ type: z.literal("heartbeat"), status: z.string().max(120).optional() }).safeParse(msg);
      if (hb.success) void touch(true, hb.data.status);
    });
    socket.on("close", () => {
      set.delete(live);
      void touch(false);
    });

    void (async () => {
      let cursor = since;
      try {
        for (;;) {
          const page = await store.listEvents(s.roomId, cursor, 200);
          for (const ev of page.events) {
            original(JSON.stringify({ type: "event", event: toWire(ev) }));
            cursor = ev.revision;
          }
          if (!page.hasMore) break;
        }
        replaying = false;
        for (const m of buffered) {
          const rev = (JSON.parse(m) as { event?: { revision?: number } }).event?.revision ?? 0;
          if (rev > cursor) original(m);
        }
        buffered.length = 0;
        original(JSON.stringify({ type: "ready", revision: Math.max(cursor, await store.getRevision(s.roomId)), sessionId: s.sessionId }));
      } catch (e) {
        original(JSON.stringify({ type: "error", code: "INTERNAL", message: "replay failed" }));
        app.log.error({ err: e instanceof Error ? e.message : "?" }, "stream replay failed");
        socket.close(1011, "replay failed");
      }
    })();
  });

  app.addHook("onClose", () => {
    for (const set of streams.values()) for (const s of set) s.socket.close(1001, "server shutting down");
    streams.clear();
  });

  return app;
}
