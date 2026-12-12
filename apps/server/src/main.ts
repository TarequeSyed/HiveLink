import type { FastifyInstance } from "fastify";
import { buildServer } from "./app.js";
import { FirebaseIdentityVerifier } from "./identity.js";
import { FirebaseStore } from "./store/firebase.js";

export interface ServerEnvConfig {
  host: string;
  port: number;
  projectId: string;
  databaseURL: string;
  apiKey?: string;
  authEmulatorUrl?: string;
}

const EMULATOR_VARS = ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "FIREBASE_DATABASE_EMULATOR_HOST"] as const;

/**
 * Reads server configuration from the environment and refuses unsafe mixes:
 * either all three Firebase emulator variables are set (development) or none are
 * (production, using Application Default Credentials).
 */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerEnvConfig {
  const projectId = env["HIVELINK_FIREBASE_PROJECT_ID"];
  const databaseURL = env["HIVELINK_FIREBASE_DATABASE_URL"];
  if (!projectId) throw new Error("HIVELINK_FIREBASE_PROJECT_ID is required");
  if (!databaseURL) throw new Error("HIVELINK_FIREBASE_DATABASE_URL is required");
  const set = EMULATOR_VARS.filter((v) => env[v]);
  if (set.length !== 0 && set.length !== EMULATOR_VARS.length) {
    throw new Error(`Set all of ${EMULATOR_VARS.join(", ")} or none of them (found only ${set.join(", ")})`);
  }
  const emulator = set.length === EMULATOR_VARS.length;
  const host = env["HIVELINK_HOST"] ?? "127.0.0.1";
  const port = Number(env["HIVELINK_PORT"] ?? 4777);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("HIVELINK_PORT must be a valid port");
  const apiKey = env["HIVELINK_FIREBASE_API_KEY"];
  if (!emulator && !apiKey) throw new Error("HIVELINK_FIREBASE_API_KEY (public web API key) is required outside the emulator");
  return {
    host,
    port,
    projectId,
    databaseURL,
    ...(apiKey ? { apiKey } : {}),
    ...(emulator
      ? { authEmulatorUrl: env["HIVELINK_PUBLIC_AUTH_EMULATOR_URL"] ?? `http://${env["FIREBASE_AUTH_EMULATOR_HOST"]}` }
      : {}),
  };
}

export async function startServer(cfg: ServerEnvConfig, logger = true): Promise<{ app: FastifyInstance; store: FirebaseStore; url: string }> {
  const store = new FirebaseStore({ projectId: cfg.projectId, databaseURL: cfg.databaseURL });
  const identity = new FirebaseIdentityVerifier({
    projectId: cfg.projectId,
    ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}),
    ...(cfg.authEmulatorUrl ? { authEmulatorUrl: cfg.authEmulatorUrl } : {}),
  });
  const app = await buildServer({ identity, store, logger });
  app.addHook("onClose", async () => {
    await store.close();
    await identity.close();
  });
  await app.listen({ host: cfg.host, port: cfg.port });
  return { app, store, url: `http://${cfg.host}:${cfg.port}` };
}
