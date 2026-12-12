/** Shared test harness. Uses the in-memory store and the TEST-ONLY identity verifier. */
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer, MemoryStore, TestIdentityVerifier, type ServerOptions, type Store } from "@hivelink/server";

export const T0 = Date.parse("2030-01-01T00:00:00.000Z");

export interface Harness {
  app: FastifyInstance;
  store: Store;
  identity: TestIdentityVerifier;
  clock: { ms: number; advance(ms: number): void };
  logs: string[];
  url?: string;
}

export async function harness(extra: Partial<ServerOptions> = {}, listen = false): Promise<Harness> {
  const clock = {
    ms: T0,
    advance(ms: number) {
      this.ms += ms;
    },
  };
  const logs: string[] = [];
  const identity = new TestIdentityVerifier();
  const store = extra.store ?? new MemoryStore();
  const app = await buildServer({
    identity,
    store,
    now: () => new Date(clock.ms),
    joinRateLimitMax: 1000,
    logger: true,
    logStream: { write: (m) => void logs.push(m) },
    ...extra,
  });
  const h: Harness = { app, store, identity, clock, logs };
  if (listen) {
    await app.listen({ host: "127.0.0.1", port: 0 });
    h.url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  } else await app.ready();
  return h;
}

export const user = (uid: string, name = uid) => ({ authorization: `Bearer ${TestIdentityVerifier.token(uid, name)}` });
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const REPO = { remote: "github.com/acme/marklab" };

export async function createRoom(h: Harness, uid = "ada", name = "Marklab", repo: { remote: string } | undefined = REPO) {
  const res = await h.app.inject({
    method: "POST",
    url: "/v1/rooms",
    headers: user(uid, uid.toUpperCase()),
    payload: { requestId: `req-${uid}-${name}`.replace(/\s/g, "-"), name, ...(repo ? { repo } : {}) },
  });
  if (res.statusCode >= 300) throw new Error(`createRoom ${res.statusCode} ${res.body}`);
  return res.json<{ roomId: string }>().roomId;
}

export async function invite(h: Harness, roomId: string, uid = "ada", payload: Record<string, unknown> = {}) {
  const res = await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/invites`, headers: user(uid), payload });
  if (res.statusCode !== 201) throw new Error(`invite ${res.statusCode} ${res.body}`);
  return res.json<{ code: string; inviteId: string; expiresAt: string }>();
}

/** Pass `null` for a joiner with no repository. */
export function join(h: Harness, code: string, uid: string, repo: { remote: string } | null = REPO, allowRepoMismatch = false) {
  return h.app.inject({
    method: "POST",
    url: "/v1/join",
    headers: user(uid, uid.toUpperCase()),
    payload: { code, ...(repo ? { repo } : {}), allowRepoMismatch },
  });
}

export async function session(h: Harness, roomId: string, uid: string, label = `${uid}-machine`) {
  const res = await h.app.inject({ method: "POST", url: `/v1/rooms/${roomId}/sessions`, headers: user(uid), payload: { label, client: "test" } });
  if (res.statusCode !== 201) throw new Error(`session ${res.statusCode} ${res.body}`);
  return res.json<{ sessionId: string; token: string }>();
}

/** Room with leader ada and member bo, each with one agent session. */
export async function twoPersonRoom(h: Harness) {
  const roomId = await createRoom(h);
  const { code } = await invite(h, roomId);
  const j = await join(h, code, "bo");
  if (j.statusCode !== 200) throw new Error(`join ${j.statusCode} ${j.body}`);
  const ada = await session(h, roomId, "ada");
  const bo = await session(h, roomId, "bo");
  return { roomId, code, ada, bo };
}

export const waitFor = async (pred: () => boolean | Promise<boolean>, ms = 5000, step = 25) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, step));
  }
  throw new Error("waitFor timed out");
};
