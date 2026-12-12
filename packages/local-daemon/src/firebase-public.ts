import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Public Firebase web config (the `firebaseConfig` snippet). These values are not
 * secrets; they identify the HiveLink Firebase project used for Google sign-in and
 * the small host registry. No admin credentials are ever needed on clients or hosts.
 */
const PublicConfigSchema = z.object({
  apiKey: z.string().min(10),
  authDomain: z.string().min(3),
  projectId: z.string().min(3),
});

export interface PublicFirebase {
  apiKey: string;
  authDomain: string;
  projectId: string;
  /** Identity Toolkit base (production or Auth emulator). */
  authBase: string;
  /** Firestore REST base ending in /v1 (production or emulator). */
  firestoreBase: string;
  emulator: boolean;
}

export const PROD_IDENTITY = "https://identitytoolkit.googleapis.com";
const DEFAULT_FILE = fileURLToPath(new URL("../../../config/firebase.public.json", import.meta.url));

/**
 * Loads the config from HIVELINK_FIREBASE_CONFIG (JSON or a file path) or from
 * config/firebase.public.json. Returns undefined if not configured. Emulators are
 * used only for `demo-` projects with both emulator variables set, so a real
 * project can never be pointed at an emulator by accident (or the reverse).
 */
export function loadPublicFirebase(env: NodeJS.ProcessEnv = process.env): PublicFirebase | undefined {
  const raw = env["HIVELINK_FIREBASE_CONFIG"];
  let text: string | undefined;
  if (raw?.trim().startsWith("{")) text = raw;
  else if (raw) text = readFileSync(raw, "utf8");
  else if (existsSync(DEFAULT_FILE)) text = readFileSync(DEFAULT_FILE, "utf8");
  if (!text) return undefined;
  const parsed = PublicConfigSchema.safeParse(JSON.parse(text));
  if (!parsed.success) return undefined;
  const c = parsed.data;
  const authEmu = env["FIREBASE_AUTH_EMULATOR_HOST"];
  const fsEmu = env["FIRESTORE_EMULATOR_HOST"];
  const emulator = c.projectId.startsWith("demo-") && Boolean(authEmu && fsEmu);
  return {
    ...c,
    emulator,
    authBase: emulator ? `http://${authEmu}` : PROD_IDENTITY,
    firestoreBase: emulator ? `http://${fsEmu}/v1` : "https://firestore.googleapis.com/v1",
  };
}

export const googleProfileKey = (projectId: string) => `google:${projectId}`;
