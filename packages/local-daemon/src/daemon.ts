import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import type { ErrorBody, ErrorCode, Item } from "@hivelink/protocol";
import { RoomConnection, type ConnectionState } from "./connection.js";
import { bindingKey, CredentialStore, normalizeServerUrl, type SessionCred } from "./credentials.js";
import { homeFiles, readJson, writeJsonAtomic } from "./files.js";
import { findProjectConfig } from "./project.js";

export const DAEMON_VERSION = "0.0.0";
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
  port = 0;
  /** Resolves when the daemon has been asked to shut down. */
  readonly stopped: Promise<void>;
  private resolveStopped!: () => void;

  constructor(private readonly opts: DaemonOptions) {
    this.creds = new CredentialStore(opts.home);
    this.files = homeFiles(opts.home);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    const parsed = StateSchema.safeParse(readJson(this.files.state) ?? {});
    this.state = parsed.success ? parsed.data : { revisions: {}, cursors: {} };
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
    return { key, cred, conn: this.conns.get(key) };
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
    this.state.cursors[ckey] = { rev: next, at: Date.now() };
    this.scheduleSave();
    return {
      roomId: cred.roomId,
      roomName: conn?.roomName ?? cred.roomName,
      sessionId: cred.sessionId,
      items,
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
      const res = await this.forward(cred, req.method, req.url, req.method === "POST" ? (req.body ?? {}) : undefined);
      return reply.status(res.status).send(res.body);
    };
    app.get("/v1/room/status", proxy);
    app.get("/v1/items", proxy);
    app.post("/v1/items", proxy);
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
