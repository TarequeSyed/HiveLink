import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import type { ErrorBody } from "@hivelink/protocol";

/** What the dashboard needs from the daemon. Everything is real daemon/server state. */
export interface DashboardBackend {
  rooms(): unknown[];
  overview(id: string): Promise<unknown>;
  memory(id: string): Promise<unknown>;
  activity(id: string, limit: number): unknown;
  decisionHistory(id: string, decisionId: string): Promise<{ status: number; body: unknown }>;
  putBrief(id: string, body: unknown): Promise<{ status: number; body: unknown }>;
  putDecision(id: string, body: unknown): Promise<{ status: number; body: unknown }>;
  planning(id: string): Promise<{ status: number; body: unknown }>;
  planningOp(id: string, body: unknown): Promise<{ status: number; body: unknown }>;
  invites(id: string): Promise<unknown>;
  createInvite(id: string, body: unknown): Promise<unknown>;
  revokeInvite(id: string, inviteId: string): Promise<unknown>;
  snapshot(id: string): { name: string; text: string } | undefined;
  onChange(fn: (change: { id: string; kind: string }) => void): () => void;
}

export class DashboardError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorBody["code"],
    message: string,
  ) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
};

/** Finds the built dashboard (apps/dashboard/out) by walking up from this module. */
export function findDashboardDir(start = dirname(fileURLToPath(import.meta.url))): string | undefined {
  const env = process.env["HIVELINK_DASHBOARD_DIR"];
  if (env && existsSync(join(env, "index.html"))) return env;
  let dir = start;
  for (let i = 0; i < 8; i++) {
    const c = join(dir, "apps", "dashboard", "out");
    if (existsSync(join(c, "index.html"))) return c;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>HiveLink</title>
<body style="background:#0d0b08;color:#f2ede3;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:440px"><h2 style="color:#f5b301">Dashboard not built</h2>
<p>This copy of HiveLink has no built dashboard. In the HiveLink folder run <code>npm run build:dashboard</code>, then <code>hivelink dashboard</code> again.</p></div></body>`;

/**
 * Serves the dashboard on 127.0.0.1 only. Access needs a session cookie that is
 * only issued through a one-time login link the CLI opens (so other local users'
 * browser tabs and websites cannot use it). Host headers are checked against DNS
 * rebinding, and state-changing requests must come from the dashboard's own origin.
 */
export class DashboardServer {
  private app: FastifyInstance | undefined;
  private readonly oneTime = new Map<string, number>();
  private readonly sessions = new Set<string>();
  private readonly streams = new Set<import("node:http").ServerResponse>();
  port = 0;

  constructor(
    private readonly backend: DashboardBackend,
    private readonly dir = findDashboardDir(),
  ) {}

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** True while it is listening. */
  get running() {
    return Boolean(this.app?.server.listening);
  }

  /** A single-use link valid for two minutes that signs a browser in to this dashboard. */
  loginUrl(): string {
    const t = randomBytes(24).toString("base64url");
    this.oneTime.set(t, Date.now() + 120_000);
    return `${this.url}/auth?t=${t}`;
  }

  async start(preferredPort = 4780): Promise<string> {
    if (this.app) return this.url;
    const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
    this.app = app;

    const cookieOf = (req: FastifyRequest) => /(?:^|;\s*)hl_dash=([A-Za-z0-9_-]{20,})/.exec(req.headers.cookie ?? "")?.[1];
    const hasSession = (req: FastifyRequest) => {
      const c = cookieOf(req);
      if (!c) return false;
      for (const s of this.sessions) if (s.length === c.length && timingSafeEqual(Buffer.from(s), Buffer.from(c))) return true;
      return false;
    };
    const deny = (reply: FastifyReply, status: number, code: ErrorBody["code"], message: string) => reply.status(status).send({ code, message } satisfies ErrorBody);

    app.addHook("onRequest", async (req, reply) => {
      const host = req.headers.host ?? "";
      if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return deny(reply, 403, "FORBIDDEN", "Invalid Host header");
      void reply.header("x-content-type-options", "nosniff");
      void reply.header("referrer-policy", "no-referrer");
      void reply.header("x-frame-options", "DENY");
      void reply.header(
        "content-security-policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      const path = req.url.split("?")[0] ?? "";
      if (!path.startsWith("/api/")) return;
      void reply.header("cache-control", "no-store");
      if (!hasSession(req)) return deny(reply, 401, "UNAUTHENTICATED", "Open the dashboard with: hivelink dashboard");
      if (req.method !== "GET") {
        const origin = req.headers.origin;
        if (origin !== `http://${host}`) return deny(reply, 403, "FORBIDDEN", "Cross-origin request blocked");
      }
    });

    app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
      if (error instanceof DashboardError) return deny(reply, error.status, error.code, error.message);
      if (error instanceof ZodError) return deny(reply, 400, "INVALID_INPUT", error.issues.map((i) => i.message).join("; "));
      if (error.statusCode && error.statusCode < 500) return deny(reply, error.statusCode, "INVALID_INPUT", "Malformed request");
      return deny(reply, 500, "INTERNAL", "Dashboard error");
    });

    app.get("/auth", (req, reply) => {
      const t = z.object({ t: z.string().max(100) }).safeParse(req.query);
      const exp = t.success ? this.oneTime.get(t.data.t) : undefined;
      if (!t.success || !exp || exp < Date.now()) {
        return reply.status(403).type("text/html; charset=utf-8").send(`<!doctype html><meta charset="utf-8"><body style="background:#0d0b08;color:#f2ede3;font-family:system-ui;padding:48px">This dashboard link has expired or was already used. Run <code>hivelink dashboard</code> again.</body>`);
      }
      this.oneTime.delete(t.data.t);
      const s = randomBytes(32).toString("base64url");
      this.sessions.add(s);
      return reply.header("set-cookie", `hl_dash=${s}; HttpOnly; SameSite=Strict; Path=/`).redirect("/");
    });

    const Id = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/) });
    app.get("/api/state", () => ({ rooms: this.backend.rooms() }));
    app.get("/api/rooms/:id/overview", (req) => this.backend.overview(Id.parse(req.params).id));
    app.get("/api/rooms/:id/memory", (req) => this.backend.memory(Id.parse(req.params).id));
    app.get("/api/rooms/:id/activity", (req) => {
      const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(300).default(100) }).parse(req.query);
      return this.backend.activity(Id.parse(req.params).id, limit);
    });
    const forward = async (reply: FastifyReply, p: Promise<{ status: number; body: unknown }>) => {
      const r = await p;
      return reply.status(r.status).send(r.body);
    };
    app.get("/api/rooms/:id/decisions/:decisionId", (req, reply) => {
      const { id, decisionId } = Id.extend({ decisionId: z.string().regex(/^DEC-\d{3,6}$/) }).parse(req.params);
      return forward(reply, this.backend.decisionHistory(id, decisionId));
    });
    app.put("/api/rooms/:id/brief", (req, reply) => forward(reply, this.backend.putBrief(Id.parse(req.params).id, req.body)));
    app.post("/api/rooms/:id/decisions", (req, reply) => forward(reply, this.backend.putDecision(Id.parse(req.params).id, req.body)));
    app.get("/api/rooms/:id/planning", (req, reply) => forward(reply, this.backend.planning(Id.parse(req.params).id)));
    app.post("/api/rooms/:id/planning/ops", (req, reply) => forward(reply, this.backend.planningOp(Id.parse(req.params).id, req.body)));
    app.get("/api/rooms/:id/invites", (req) => this.backend.invites(Id.parse(req.params).id));
    app.post("/api/rooms/:id/invites", (req) => this.backend.createInvite(Id.parse(req.params).id, req.body ?? {}));
    app.delete("/api/rooms/:id/invites/:inviteId", (req) => {
      const { id, inviteId } = Id.extend({ inviteId: z.string().max(64) }).parse(req.params);
      return this.backend.revokeInvite(id, inviteId);
    });
    app.get("/api/rooms/:id/snapshot", (req, reply) => {
      const s = this.backend.snapshot(Id.parse(req.params).id);
      if (!s) throw new DashboardError(404, "NOT_FOUND", "No memory synced yet");
      return reply.header("content-type", "text/yaml; charset=utf-8").header("content-disposition", `attachment; filename="${s.name}"`).send(s.text);
    });

    // Live updates (server-sent events). The page refetches what changed.
    app.get("/api/stream", (req, reply) => {
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hivelink\n\n");
      this.streams.add(res);
      const off = this.backend.onChange((c) => res.write(`data: ${JSON.stringify(c)}\n\n`));
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.raw.on("close", () => {
        off();
        clearInterval(ping);
        this.streams.delete(res);
      });
    });

    // Static dashboard (Next.js static export).
    const root = this.dir ? resolve(this.dir) : undefined;
    app.get("/*", (req, reply) => {
      if (!root) return reply.type("text/html; charset=utf-8").send(NOT_BUILT);
      const path = decodeURIComponent((req.url.split("?")[0] ?? "/").replace(/\/+$/, "")) || "/index";
      const candidates = [path, `${path}.html`, join(path, "index.html")].map((p) => normalize(join(root, p)));
      const file = candidates.find((f) => (f === root || f.startsWith(root + sep)) && existsSync(f) && statSync(f).isFile());
      if (!file) {
        const notFound = join(root, "404.html");
        return reply.status(404).type("text/html; charset=utf-8").send(existsSync(notFound) ? readFileSync(notFound) : "Not found");
      }
      const ext = extname(file);
      if (file.includes(`${sep}_next${sep}static${sep}`)) void reply.header("cache-control", "public, max-age=31536000, immutable");
      return reply.type(MIME[ext] ?? "application/octet-stream").send(readFileSync(file));
    });

    try {
      await app.listen({ host: "127.0.0.1", port: preferredPort });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || preferredPort === 0) throw e;
      await app.listen({ host: "127.0.0.1", port: 0 });
    }
    const a = app.server.address();
    this.port = typeof a === "object" && a ? a.port : preferredPort;
    return this.url;
  }

  async stop() {
    const app = this.app;
    this.app = undefined;
    if (!app) return;
    // Live-update streams are hijacked responses that never end on their own; end them so close() can finish.
    for (const res of this.streams) res.end();
    this.streams.clear();
    app.server.closeAllConnections();
    await app.close();
  }
}
