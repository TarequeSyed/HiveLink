import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { HiveLinkError, joinLink, MemoryStateSchema, type ErrorBody, type ErrorCode, type Item, type PlanningView, type StreamEvent } from "@hivelink/protocol";
import { UserApi } from "./api.js";
import { DashboardError, DashboardServer, type DashboardBackend } from "./dashboard-server.js";
import { renderSnapshot, writeSnapshot, type CachedMemory } from "./memory-cache.js";
import { RoomConnection, type ConnectionState } from "./connection.js";
import { bindingKey, CredentialStore, normalizeServerUrl, type SessionCred } from "./credentials.js";
import { homeFiles, readJson, writeJsonAtomic } from "./files.js";
import { findProjectConfig } from "./project.js";

export const DAEMON_VERSION = "0.1.1";
export const WORKSPACE_HEADER = "x-hivelink-workspace";

export const DaemonInfoSchema = z.object({
  pid: z.number().int(),
  port: z.number().int(),
  token: z.string(),
  startedAt: z.string(),
  version: z.string(),
});
export type DaemonInfo = z.infer<typeof DaemonInfoSchema>;

const StateSchema = z.object({
  revisions: z.record(z.string(), z.number()).default({}),
  cursors: z.record(z.string(), z.object({ rev: z.number(), at: z.number() })).default({}),
  /** Project folders on this machine bound to each room (memory.hive is written into each). */
  roots: z.record(z.string(), z.array(z.string())).default({}),
  /** Host only: the public URL teammates use, for join links in the dashboard. */
  publicUrls: z.record(z.string(), z.string()).default({}),
  /** Last known shared memory per room, so it is still readable (marked stale) when offline. */
  memory: z.record(z.string(), z.object({ memory: z.unknown(), syncedAt: z.string() })).default({}),
});

export interface DaemonOptions {
  home: string;
  /** 0 picks a free port. Default 4781. */
  port?: number;
  heartbeatMs?: number;
  fetchImpl?: typeof fetch;
  log?: boolean;
}

export interface BindingStatus {
  serverUrl: string;
  roomId: string;
  roomName: string;
  sessionId: string;
  state: ConnectionState;
  revision: number | null;
  lastError?: string;
  lastConnectedAt?: string;
  cachedItems: number;
}

const STATUS: Record<ErrorCode, number> = {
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

const MAX_CURSORS = 500;

/**
 * The local HiveLink daemon. One per user (per HIVELINK_HOME). It owns the room
 * connections so the CLI, every MCP adapter process and the hooks share one
 * event stream per room instead of each polling the server. Its HTTP API binds
 * to 127.0.0.1 only and requires the token from daemon.json.
 */
export class Daemon {
  readonly creds: CredentialStore;
  private readonly files: ReturnType<typeof homeFiles>;
  private readonly token = randomBytes(32).toString("base64url");
  private readonly conns = new Map<string, RoomConnection>();
  private app: FastifyInstance | undefined;
  private state: z.infer<typeof StateSchema>;
  private saveTimer: NodeJS.Timeout | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly memCache = new Map<string, CachedMemory>();
  private readonly memFetching = new Map<string, Promise<void>>();
  private readonly overviewCache = new Map<string, { at: number; data: unknown }>();
  private readonly snapshotTimers = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<(c: { id: string; kind: string }) => void>();
  private dashboard: DashboardServer | undefined;
  port = 0;
  /** Resolves when the daemon has been asked to shut down. */
  readonly stopped: Promise<void>;
  private resolveStopped!: () => void;

  constructor(private readonly opts: DaemonOptions) {
    this.creds = new CredentialStore(opts.home);
    this.files = homeFiles(opts.home);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    const parsed = StateSchema.safeParse(readJson(this.files.state) ?? {});
    this.state = parsed.success ? parsed.data : { revisions: {}, cursors: {}, roots: {}, publicUrls: {}, memory: {} };
    for (const [k, v] of Object.entries(this.state.memory)) {
      const m = MemoryStateSchema.safeParse(v.memory);
      if (m.success) this.memCache.set(k, { memory: m.data, syncedAt: v.syncedAt });
    }
    this.stopped = new Promise((r) => (this.resolveStopped = r));
  }

  private log(m: string) {
    if (!this.opts.log) return;
    try {
      appendFileSync(this.files.log, `${new Date().toISOString()} ${m}\n`);
    } catch {
      /* ignore */
    }
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 500);
    this.saveTimer.unref();
  }
  private saveNow() {
    const cursors = Object.entries(this.state.cursors).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_CURSORS);
    this.state.cursors = Object.fromEntries(cursors);
    writeJsonAtomic(this.files.state, this.state);
  }

  /** Starts or stops room connections to match the credential store. */
  reload() {
    const wanted = new Map<string, SessionCred>();
    for (const c of this.creds.sessions()) if (!c.revoked) wanted.set(bindingKey(c.serverUrl, c.roomId), c);
    for (const [k, conn] of this.conns) {
      const w = wanted.get(k);
      if (!w || w.token !== conn.cred.token) {
        conn.stop();
        this.conns.delete(k);
      }
    }
    for (const [k, cred] of wanted) {
      if (this.conns.has(k)) continue;
      const conn = new RoomConnection(cred, {
        ...(this.opts.heartbeatMs ? { heartbeatMs: this.opts.heartbeatMs } : {}),
        ...(this.state.revisions[k] !== undefined ? { initialRevision: this.state.revisions[k] } : {}),
        fetchImpl: this.fetchImpl,
        log: (m) => this.log(m),
        onRevision: (rev) => {
          this.state.revisions[k] = rev;
          this.scheduleSave();
        },
        onRevoked: () => this.creds.markRevoked(cred.serverUrl, cred.roomId),
        onStateChange: (s) => {
          this.emit(k, "connection");
          if (s === "online") void this.refreshMemory(k);
          this.scheduleSnapshot(k); // stale flag follows the connection
        },
        onEvent: (ev) => this.onRoomEvent(k, ev),
      });
      this.conns.set(k, conn);
      conn.start();
    }
  }

  status(): BindingStatus[] {
    return [...this.conns.values()].map((c) => ({
      serverUrl: c.cred.serverUrl,
      roomId: c.cred.roomId,
      roomName: c.roomName,
      sessionId: c.sessionId,
      state: c.state,
      revision: c.revision ?? null,
      ...(c.lastError ? { lastError: c.lastError } : {}),
      ...(c.lastConnectedAt ? { lastConnectedAt: c.lastConnectedAt } : {}),
      cachedItems: c.items.length,
    }));
  }

  connection(serverUrl: string, roomId: string) {
    return this.conns.get(bindingKey(serverUrl, roomId));
  }

  // ---- shared memory cache and memory.hive ----------------------------------------

  /** Short, stable, URL-safe id for a room binding (used by the dashboard). */
  static idOf(key: string) {
    return createHash("sha256").update(key).digest("base64url").slice(0, 12);
  }

  private keyOf(id: string): string {
    for (const k of this.conns.keys()) if (Daemon.idOf(k) === id) return k;
    throw new DashboardError(404, "NOT_FOUND", "Unknown room on this machine");
  }

  private emit(key: string, kind: string) {
    const c = { id: Daemon.idOf(key), kind };
    for (const l of this.listeners) l(c);
  }

  private onRoomEvent(key: string, ev: StreamEvent) {
    this.emit(key, "event");
    if (ev.type === "decision" || ev.type === "memory.brief") {
      const cached = this.memCache.get(key);
      if (!cached || ev.revision > cached.memory.revision) void this.refreshMemory(key);
    }
    if (ev.type === "planning") this.emit(key, "planning");
    if (ev.type.startsWith("member.") || ev.type.startsWith("session.") || ev.type.startsWith("invite.")) {
      this.overviewCache.delete(key);
      this.emit(key, "members");
    }
  }

  /** Fetches shared memory once (concurrent callers share one request) and rewrites the snapshots. */
  refreshMemory(key: string): Promise<void> {
    const running = this.memFetching.get(key);
    if (running) return running;
    const conn = this.conns.get(key);
    if (!conn) return Promise.resolve();
    const p = (async () => {
      const res = await this.forward(conn.cred, "GET", "/v1/memory");
      if (res.status !== 200) return;
      const m = MemoryStateSchema.safeParse(res.body);
      if (!m.success) return;
      const prev = this.memCache.get(key);
      const cached = { memory: m.data, syncedAt: new Date().toISOString() };
      this.memCache.set(key, cached);
      this.state.memory[key] = cached;
      this.scheduleSave();
      this.scheduleSnapshot(key, 0);
      if (!prev || prev.memory.revision !== m.data.revision || JSON.stringify(prev.memory) !== JSON.stringify(m.data)) this.emit(key, "memory");
    })().finally(() => this.memFetching.delete(key));
    this.memFetching.set(key, p);
    return p;
  }

  private registerRoot(key: string, root: string) {
    const roots = this.state.roots[key] ?? [];
    if (!roots.includes(root)) {
      this.state.roots[key] = [...roots, root].slice(-20);
      this.scheduleSave();
      this.scheduleSnapshot(key, 0);
    }
  }

  private snapshotText(key: string): string | undefined {
    const cached = this.memCache.get(key);
    const conn = this.conns.get(key);
    if (!cached || !conn) return undefined;
    return renderSnapshot(cached, {
      roomId: conn.cred.roomId,
      project: conn.roomName,
      serverUrl: normalizeServerUrl(conn.cred.serverUrl),
      connection: conn.state,
      stale: conn.state !== "online",
    });
  }

  /** Debounced: (re)writes `<root>/.hivelink/memory.hive` for every project folder of this room. */
  private scheduleSnapshot(key: string, delayMs = 250) {
    clearTimeout(this.snapshotTimers.get(key));
    const t = setTimeout(() => {
      this.snapshotTimers.delete(key);
      this.writeSnapshots(key);
    }, delayMs);
    t.unref();
    this.snapshotTimers.set(key, t);
  }

  private writeSnapshots(key: string): string[] {
    const text = this.snapshotText(key);
    if (!text) return [];
    const written: string[] = [];
    for (const root of this.state.roots[key] ?? []) {
      try {
        // Only write into folders that are still this room's project.
        const p = findProjectConfig(root);
        const conn = this.conns.get(key);
        if (p?.root !== root || !conn || p.config.roomId !== conn.cred.roomId) continue;
        written.push(writeSnapshot(root, text));
      } catch (e) {
        this.log(`snapshot write failed for ${root}: ${e instanceof Error ? e.message : "error"}`);
      }
    }
    return written;
  }

  // ---- dashboard backend ---------------------------------------------------------

  private backend(): DashboardBackend {
    const need = (id: string) => {
      const key = this.keyOf(id);
      const conn = this.conns.get(key)!;
      return { key, conn, cred: conn.cred };
    };
    const userApi = (cred: SessionCred) => new UserApi(cred.serverUrl, this.creds, this.fetchImpl);
    const asDashError = (e: unknown): never => {
      if (e instanceof HiveLinkError) {
        const status = STATUS[e.code] ?? 500;
        throw new DashboardError(status, e.code, e.message);
      }
      throw e;
    };
    return {
      rooms: () =>
        [...this.conns.entries()].map(([key, c]) => {
          const m = this.memCache.get(key);
          return {
            id: Daemon.idOf(key),
            roomId: c.cred.roomId,
            roomName: c.roomName,
            serverUrl: normalizeServerUrl(c.cred.serverUrl),
            sessionId: c.sessionId,
            connection: c.state,
            revision: c.revision ?? null,
            lastError: c.lastError ?? null,
            lastConnectedAt: c.lastConnectedAt ?? null,
            memoryRevision: m?.memory.revision ?? null,
            lastSync: m?.syncedAt ?? null,
            stale: c.state !== "online",
            roots: this.state.roots[key] ?? [],
            publicUrl: this.state.publicUrls[key] ?? null,
            isHostHere: /^http:\/\/(127\.0\.0\.1|localhost):/.test(c.cred.serverUrl),
          };
        }),
      overview: async (id) => {
        const { key, conn, cred } = need(id);
        const cached = this.overviewCache.get(key);
        if (cached && Date.now() - cached.at < 3000) return { ...(cached.data as object), stale: conn.state !== "online" };
        const res = await this.forward(cred, "GET", `/v1/rooms/${encodeURIComponent(cred.roomId)}`);
        if (res.status === 200) {
          const data = { room: res.body, fetchedAt: new Date().toISOString(), thisSessionId: cred.sessionId };
          this.overviewCache.set(key, { at: Date.now(), data });
          return { ...data, stale: conn.state !== "online" };
        }
        if (cached) return { ...(cached.data as object), stale: true };
        const err = res.body as ErrorBody;
        throw new DashboardError(res.status, err.code ?? "INTERNAL", err.message ?? "Room unavailable");
      },
      memory: async (id) => {
        const { key, conn } = need(id);
        if (!this.memCache.get(key) && conn.state === "online") await this.refreshMemory(key);
        const m = this.memCache.get(key);
        return { memory: m?.memory ?? null, syncedAt: m?.syncedAt ?? null, stale: conn.state !== "online", connection: conn.state };
      },
      activity: (id, limit) => {
        const { conn } = need(id);
        return { events: conn.events.slice(-limit).reverse(), revision: conn.revision ?? null, stale: conn.state !== "online" };
      },
      decisionHistory: (id, decisionId) => this.forward(need(id).cred, "GET", `/v1/memory/decisions/${decisionId}`),
      putBrief: async (id, body) => {
        const { key, cred } = need(id);
        const r = await this.forward(cred, "PUT", "/v1/memory/brief", body);
        if (r.status < 300) void this.refreshMemory(key);
        return r;
      },
      putDecision: async (id, body) => {
        const { key, cred } = need(id);
        const r = await this.forward(cred, "POST", "/v1/memory/decisions", body);
        if (r.status < 300) void this.refreshMemory(key);
        return r;
      },
      planning: (id) => this.forward(need(id).cred, "GET", "/v1/planning"),
      // A person acting in the dashboard uses their own sign-in, so the server records a human actor
      // (the only kind that may approve). Agent sessions go through /v1/planning/ops instead.
      planningOp: async (id, body) => {
        const { cred } = need(id);
        return userApi(cred).send("POST", `/v1/rooms/${encodeURIComponent(cred.roomId)}/planning/ops`, body).catch(asDashError);
      },
      invites: async (id) => {
        const { cred } = need(id);
        return { invites: await userApi(cred).listInvites(cred.roomId).catch(asDashError) };
      },
      createInvite: async (id, body) => {
        const { key, cred } = need(id);
        const o = z.object({ ttlMinutes: z.number().int().min(1).max(10_080).optional(), maxUses: z.number().int().min(1).max(50).optional() }).parse(body);
        const inv = await userApi(cred)
          .createInvite(cred.roomId, { ...(o.ttlMinutes ? { ttlMinutes: o.ttlMinutes } : {}), ...(o.maxUses ? { maxUses: o.maxUses } : {}) })
          .catch(asDashError);
        const pub = this.state.publicUrls[key];
        return { ...inv, link: pub ? joinLink(pub, inv.code) : null };
      },
      revokeInvite: async (id, inviteId) => {
        const { cred } = need(id);
        await userApi(cred).revokeInvite(cred.roomId, inviteId).catch(asDashError);
        return { revoked: true };
      },
      snapshot: (id) => {
        const { key, conn } = need(id);
        const text = this.snapshotText(key);
        return text ? { name: `${conn.roomName.replace(/[^A-Za-z0-9_-]+/g, "-").toLowerCase() || "project"}.memory.hive`, text } : undefined;
      },
      onChange: (fn) => {
        this.listeners.add(fn);
        return () => void this.listeners.delete(fn);
      },
    };
  }

  /** Starts the dashboard (once) and returns its URL and a one-time sign-in link. */
  async openDashboard(port?: number): Promise<{ url: string; loginUrl: string }> {
    if (!this.dashboard?.running) {
      this.dashboard = new DashboardServer(this.backend());
      await this.dashboard.start(port ?? 4780);
      this.log(`dashboard on ${this.dashboard.url}`);
    }
    return { url: this.dashboard.url, loginUrl: this.dashboard.loginUrl() };
  }

  /** Resolves a workspace path to its room binding via hivelink.config.json. */
  private resolve(workspace: string | undefined): { key: string; cred: SessionCred; conn: RoomConnection | undefined } {
    if (!workspace || !isAbsolute(workspace)) throw new LocalError("INVALID_INPUT", `Missing or relative ${WORKSPACE_HEADER}`);
    const project = findProjectConfig(workspace);
    if (!project) throw new LocalError("NOT_FOUND", "This workspace is not a HiveLink project (no hivelink.config.json). Run: hivelink create or hivelink join");
    const { serverUrl, roomId } = project.config;
    const cred = this.creds.session(serverUrl, roomId);
    if (!cred) throw new LocalError("UNAUTHENTICATED", "No agent session for this project on this machine. Run: hivelink join <code> (or hivelink reconnect)");
    if (cred.revoked) throw new LocalError("UNAUTHENTICATED", "This machine's agent session was revoked. Run: hivelink reconnect");
    const key = bindingKey(serverUrl, roomId);
    if (!this.conns.has(key)) this.reload();
    this.registerRoot(key, project.root);
    return { key, cred, conn: this.conns.get(key) };
  }

  /** Runs the contract check for a workspace (checker loaded on first use; it pulls in TypeScript). */
  private async runWorkspaceCheck(workspace: string, cred: SessionCred, o: { report: boolean; strict: boolean; component?: string | undefined }) {
    const checker = await import("@hivelink/checker");
    const root = findProjectConfig(workspace)!.root;
    let lock: Awaited<ReturnType<typeof checker.readLock>>;
    try {
      lock = checker.readLock(root);
    } catch (e) {
      throw new LocalError("INVALID_INPUT", e instanceof Error ? e.message : String(e));
    }
    const res = await this.forward(cred, "GET", "/v1/planning");
    const live = res.status === 200 ? checker.fromPlanning(res.body as PlanningView, cred.roomId) : undefined;
    const liveError = live ? undefined : ((res.body as ErrorBody | undefined)?.message ?? `HTTP ${res.status}`);
    const contracts = live ?? lock;
    if (!contracts) throw new LocalError("OFFLINE", `Cannot check: the room is unreachable (${liveError}) and there is no ${checker.LOCK_FILE}.`);
    const report = checker.runCheck({ root, contracts, lock: live ? lock : undefined, liveError, strict: o.strict });
    let reported = false;
    if (o.report && live) {
      const op = checker.checkReportOp(report, root, o.component);
      if (op) reported = (await this.forward(cred, "POST", "/v1/planning/ops", { requestId: `check-${randomUUID()}`, op })).status < 300;
    }
    return { ...report, diagnostics: report.diagnostics.slice(0, 100), truncated: report.diagnostics.length > 100, reported };
  }

  /** Contract ids this workspace builds on: from its committed lock, if any. */
  private boundContracts(workspace: string | undefined): Map<string, string> {
    const root = workspace ? findProjectConfig(workspace)?.root : undefined;
    const lock = root ? (readJson(join(root, "hivelink.contracts.json")) as { contracts?: { id: string; ref: string }[] } | undefined) : undefined;
    return new Map((lock?.contracts ?? []).map((c) => [c.id, c.ref]));
  }

  private async updates(workspace: string | undefined, conversation: string, limit: number) {
    const { key, cred, conn } = this.resolve(workspace);
    const ckey = `${key}|${conversation}`;
    const cursor = this.state.cursors[ckey]?.rev;
    const head = conn?.revision ?? 0;
    const notOwn = (i: Item) => i.author.sessionId !== cred.sessionId;
    let items: Item[];
    let hasMore = false;
    let next: number;
    if (cursor === undefined) {
      // New conversation: baseline of the most recent shared items, then follow from the head.
      items = (conn?.items ?? []).filter(notOwn).slice(-limit);
      next = head;
    } else if (conn && cursor >= conn.cacheFloor) {
      const newer = conn.items.filter((i) => i.revision > cursor);
      const page = newer.slice(0, limit);
      hasMore = newer.length > page.length;
      next = hasMore ? (page[page.length - 1]?.revision ?? cursor) : Math.max(cursor, head);
      items = page.filter(notOwn);
    } else {
      // Cache does not cover the cursor (e.g. daemon restarted): ask the server.
      const res = await this.forward(cred, "GET", `/v1/items?sinceRevision=${cursor}&limit=${limit}`);
      const body = res.body as { items?: Item[]; hasMore?: boolean; revision?: number };
      if (res.status !== 200 || !Array.isArray(body.items)) throw new LocalError("OFFLINE", "Server unavailable");
      const page = body.items;
      hasMore = Boolean(body.hasMore);
      next = hasMore ? (page[page.length - 1]?.revision ?? cursor) : Math.max(cursor, body.revision ?? cursor);
      items = page.filter(notOwn);
    }
    const bound = this.boundContracts(workspace);
    // Planning changes by others (proposals, contracts, tasks) since the cursor, as one-line summaries.
    // Best effort from the recent-event cache; agents get full state from the planning tools.
    const planning =
      cursor === undefined
        ? []
        : (conn?.events ?? [])
            .filter((e) => e.type === "planning" && e.revision > cursor && e.revision <= next && e.actorSessionId !== cred.sessionId)
            .slice(-limit)
            .map((e) => {
              const entry: { revision: number; summary: string; action?: string } = { revision: e.revision, summary: String(e.data["summary"] ?? e.data["op"] ?? "planning change") };
              // Targeted notice: a new approved version of a contract this workspace builds on.
              if (e.data["op"] === "contract.decide" && e.data["outcome"] === "approved") {
                const id = String(e.data["id"]);
                const mine = bound.get(id);
                if (mine && mine !== `${id}@${String(e.data["version"])}`) entry.action = `${id} is now v${String(e.data["version"])}; this workspace builds on ${mine}. Run hivelink contracts pull, update the code, then call validate_implementation.`;
              }
              return entry;
            });
    this.state.cursors[ckey] = { rev: next, at: Date.now() };
    this.scheduleSave();
    return {
      roomId: cred.roomId,
      roomName: conn?.roomName ?? cred.roomName,
      sessionId: cred.sessionId,
      items,
      planning,
      hasMore,
      revision: Math.max(head, next),
      connection: conn?.state ?? "connecting",
      stale: conn?.state !== "online",
    };
  }

  private async forward(cred: SessionCred, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${normalizeServerUrl(cred.serverUrl)}${path}`, {
        method,
        headers: { authorization: `Bearer ${cred.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { status: 503, body: { code: "OFFLINE", message: "HiveLink server unreachable; showing nothing new. Retry when reconnected." } satisfies ErrorBody };
    }
    const json: unknown = await res.json().catch(() => ({ code: "INTERNAL", message: `HTTP ${res.status}` }));
    if (res.status === 401) {
      this.creds.markRevoked(cred.serverUrl, cred.roomId);
      this.connection(cred.serverUrl, cred.roomId)?.stop();
    }
    return { status: res.status, body: json };
  }

  async start(): Promise<DaemonInfo> {
    const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
    this.app = app;
    const expected = Buffer.from(this.token);

    app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
      // Browsers send Origin; this API is for local processes only (anti-CSRF, anti DNS-rebinding).
      if (req.headers.origin) return deny(reply, "FORBIDDEN", "Cross-origin requests are not allowed");
      const host = req.headers.host ?? "";
      if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return deny(reply, "FORBIDDEN", "Invalid Host header");
      const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization ?? "");
      const got = Buffer.from(m?.[1] ?? "");
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) return deny(reply, "UNAUTHENTICATED", "Invalid daemon token");
    });
    app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
      if (error instanceof LocalError) return deny(reply, error.code, error.message);
      if (error instanceof ZodError) return deny(reply, "INVALID_INPUT", error.issues.map((i) => i.message).join("; "));
      return deny(reply, "INTERNAL", "Internal daemon error");
    });

    app.get("/local/health", () => ({ ok: true, pid: process.pid, version: DAEMON_VERSION }));
    app.get("/local/status", () => ({ pid: process.pid, version: DAEMON_VERSION, bindings: this.status() }));
    app.post("/local/reload", () => {
      this.reload();
      return { bindings: this.status() };
    });
    app.post("/local/shutdown", () => {
      setTimeout(() => void this.stop(), 50).unref();
      return { stopping: true };
    });
    app.get("/local/updates", async (req) => {
      const q = z
        .object({
          workspace: z.string().min(1).max(1024),
          conversation: z.string().max(128).default("default"),
          limit: z.coerce.number().int().min(1).max(50).default(10),
        })
        .parse(req.query);
      return this.updates(q.workspace, q.conversation || "default", q.limit);
    });

    // Agent proxy: the MCP adapter talks to the daemon; identity comes from this machine's session for the workspace's room.
    const proxy = async (req: FastifyRequest, reply: FastifyReply) => {
      const ws = req.headers[WORKSPACE_HEADER];
      const { cred } = this.resolve(Array.isArray(ws) ? ws[0] : ws);
      const res = await this.forward(cred, req.method, req.url, req.method === "POST" || req.method === "PUT" ? (req.body ?? {}) : undefined);
      return reply.status(res.status).send(res.body);
    };
    app.get("/v1/room/status", proxy);
    app.get("/v1/items", proxy);
    app.post("/v1/items", proxy);
    app.get("/v1/memory", proxy);
    app.put("/v1/memory/brief", proxy);
    app.post("/v1/memory/decisions", proxy);
    app.get("/v1/memory/decisions/:id", proxy);
    app.get("/v1/planning", proxy);
    app.post("/v1/planning/ops", proxy);
    // Agents (report_validation_result): report this workspace's branch, commit and a validation result. Git is only read.
    app.post("/local/branch", async (req) => {
      const ws = req.headers[WORKSPACE_HEADER];
      const workspace = Array.isArray(ws) ? ws[0] : ws;
      const { cred } = this.resolve(workspace);
      const b = z
        .object({
          taskId: z.string().regex(/^TASK-\d{3,6}$/).optional(),
          component: z.string().min(1).max(60).optional(),
          validation: z.object({ kind: z.enum(["tests", "build", "lint", "typecheck", "contract", "other"]), status: z.enum(["pass", "fail"]), summary: z.string().min(1).max(500) }).optional(),
        })
        .parse(req.body ?? {});
      const { branchInfo } = await import("@hivelink/checker");
      const info = await branchInfo(findProjectConfig(workspace!)!.root);
      if (!info) throw new LocalError("NOT_FOUND", "This workspace is not a Git repository with commits.");
      const res = await this.forward(cred, "POST", "/v1/planning/ops", { requestId: `branch-${randomUUID()}`, op: { op: "branch.report", branch: info.branch, commit: info.commit, pushed: info.pushed, ...b } });
      if (res.status >= 300) {
        const e = res.body as ErrorBody;
        throw new LocalError(e.code ?? "INTERNAL", e.message ?? `HTTP ${res.status}`);
      }
      return { ...info, reported: true };
    });
    // Agents (validate_implementation): run hivelink check in the workspace and post the result to the room.
    app.post("/local/check", async (req) => {
      const ws = req.headers[WORKSPACE_HEADER];
      const workspace = Array.isArray(ws) ? ws[0] : ws;
      const { cred } = this.resolve(workspace);
      const b = z.object({ report: z.boolean().default(true), strict: z.boolean().default(false), component: z.string().min(1).max(60).optional() }).parse(req.body ?? {});
      return this.runWorkspaceCheck(workspace!, cred, b);
    });

    // CLI: tell the daemon about a project folder (and, on the host, its public URL).
    app.post("/local/register", (req) => {
      const b = z.object({ workspace: z.string().min(1).max(1024), publicUrl: z.string().url().max(300).optional() }).parse(req.body ?? {});
      const { key } = this.resolve(b.workspace);
      if (b.publicUrl) {
        this.state.publicUrls[key] = b.publicUrl.replace(/\/+$/, "");
        this.scheduleSave();
      }
      void this.refreshMemory(key);
      return { registered: true };
    });
    // CLI: fetch shared memory now and rewrite memory.hive.
    app.post("/local/sync", async (req) => {
      const b = z.object({ workspace: z.string().min(1).max(1024) }).parse(req.body ?? {});
      const { key, conn } = this.resolve(b.workspace);
      await this.refreshMemory(key);
      const files = this.writeSnapshots(key);
      const m = this.memCache.get(key);
      return { connection: conn?.state ?? "connecting", memoryRevision: m?.memory.revision ?? null, lastSync: m?.syncedAt ?? null, decisions: m?.memory.decisions.length ?? 0, files };
    });
    // CLI: start the dashboard and get a one-time sign-in link.
    app.post("/local/dashboard", async (req) => {
      const b = z.object({ port: z.number().int().min(0).max(65535).optional() }).parse(req.body ?? {});
      return this.openDashboard(b.port);
    });
    app.post("/v1/heartbeat", async (req, reply) => {
      const ws = req.headers[WORKSPACE_HEADER];
      const { cred } = this.resolve(Array.isArray(ws) ? ws[0] : ws);
      const status = z.object({ status: z.string().max(120).optional() }).parse(req.body ?? {}).status;
      this.connection(cred.serverUrl, cred.roomId)?.setStatus(status);
      return proxy(req, reply);
    });

    const wanted = this.opts.port ?? 4781;
    try {
      await app.listen({ host: "127.0.0.1", port: wanted });
    } catch (e) {
      if (wanted === 0 || (e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
      this.log(`port ${wanted} busy, using a free port`);
      await app.listen({ host: "127.0.0.1", port: 0 });
    }
    const addr = app.server.address();
    this.port = typeof addr === "object" && addr ? addr.port : wanted;
    this.reload();
    const info: DaemonInfo = { pid: process.pid, port: this.port, token: this.token, startedAt: new Date().toISOString(), version: DAEMON_VERSION };
    writeJsonAtomic(this.files.daemon, info, true);
    this.log(`daemon started on 127.0.0.1:${this.port}`);
    return info;
  }

  async stop() {
    for (const t of this.snapshotTimers.values()) clearTimeout(t);
    // Never let the dashboard block shutdown (an open live-update stream once kept it waiting forever).
    await Promise.race([this.dashboard?.stop().catch(() => undefined), new Promise((r) => setTimeout(r, 2000).unref())]);
    this.dashboard = undefined;
    for (const c of this.conns.values()) c.stop();
    this.conns.clear();
    clearTimeout(this.saveTimer);
    this.saveNow();
    await this.app?.close();
    const current = DaemonInfoSchema.safeParse(readJson(this.files.daemon));
    if (current.success && current.data.token === this.token) {
      writeJsonAtomic(this.files.daemon, { ...current.data, pid: -1, port: -1 }, true);
    }
    this.log("daemon stopped");
    this.resolveStopped();
  }
}

export class LocalError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function deny(reply: FastifyReply, code: ErrorCode, message: string) {
  const body: ErrorBody = { code, message };
  return reply.status(STATUS[code]).send(body);
}
