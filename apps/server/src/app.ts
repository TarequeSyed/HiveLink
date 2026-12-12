import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import {
  ListItemsQuerySchema,
  PostItemRequestSchema,
  redactSecrets,
  type ErrorBody,
  type ErrorCode,
  type RoomStatus,
} from "@hivelink/protocol";
import { hashToken, type Principal, type TokenRegistry } from "./auth.js";
import { InMemoryRoomStore, RequestIdConflictError, type RoomStore } from "./store.js";

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export interface ServerOptions {
  tokens: TokenRegistry;
  store?: RoomStore;
  /** Requests per window per credential. Default 300 per minute. */
  rateLimitMax?: number;
  rateLimitWindow?: string;
  logger?: boolean;
  /** Destination for logs (tests capture it to prove no credentials are logged). */
  logStream?: { write(msg: string): void };
}

const STATUS_FOR: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  STALE_REVISION: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

function fail(reply: FastifyReply, code: ErrorCode, message: string, revision?: number) {
  const body: ErrorBody = { code, message, ...(revision !== undefined ? { revision } : {}) };
  return reply.status(STATUS_FOR[code]).send(body);
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const store = opts.store ?? new InMemoryRoomStore();
  const app = Fastify({
    bodyLimit: 64 * 1024,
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
      return auth ? `tok:${hashToken(auth)}` : `ip:${req.ip}`;
    },
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (error instanceof ZodError) {
      return fail(reply, "INVALID_INPUT", error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    if (error instanceof RequestIdConflictError) return fail(reply, "INVALID_INPUT", error.message);
    if (error.statusCode === 429) return fail(reply, "RATE_LIMITED", "Too many requests");
    if (error.statusCode === 413) return fail(reply, "INVALID_INPUT", "Request body too large");
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return fail(reply, "INVALID_INPUT", "Malformed request");
    }
    app.log.error({ err: error.message }, "unhandled error");
    return fail(reply, "INTERNAL", "Internal error");
  });

  app.setNotFoundHandler((_req, reply) => fail(reply, "NOT_FOUND", "Route not found"));

  app.get("/healthz", () => ({ ok: true }));

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.url === "/healthz") return;
    const header = req.headers.authorization;
    const match = header ? /^Bearer\s+(\S+)$/.exec(header) : null;
    const principal = match?.[1] ? opts.tokens.authenticate(match[1]) : undefined;
    if (!principal) return fail(reply, "UNAUTHENTICATED", "Missing or invalid credential");
    req.principal = principal;
  });

  function principalOf(req: FastifyRequest): Principal {
    if (!req.principal) throw new Error("principal missing after auth hook");
    return req.principal;
  }

  app.get("/v1/room/status", async (req): Promise<RoomStatus> => {
    const p = principalOf(req);
    return {
      roomId: p.roomId,
      roomName: p.roomName,
      revision: await store.roomRevision(p.roomId),
      identity: { memberId: p.memberId, displayName: p.displayName, sessionId: p.sessionId },
    };
  });

  app.post("/v1/items", async (req, reply) => {
    const p = principalOf(req);
    const parsed = PostItemRequestSchema.parse(req.body);
    const clean = {
      ...parsed,
      body: redactSecrets(parsed.body),
      ...(parsed.title !== undefined ? { title: redactSecrets(parsed.title) } : {}),
    };
    const result = await store.postItem(
      p.roomId,
      { memberId: p.memberId, displayName: p.displayName, sessionId: p.sessionId },
      clean,
    );
    return reply.status(result.duplicate ? 200 : 201).send(result);
  });

  app.get("/v1/items", async (req) => {
    const p = principalOf(req);
    const query = ListItemsQuerySchema.parse(req.query);
    return store.listItems(p.roomId, query);
  });

  return app;
}
