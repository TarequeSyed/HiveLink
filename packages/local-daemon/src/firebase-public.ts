import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
/**
 * Finds config/firebase.public.json by walking up from this module's folder. In the
 * repository the module lives in packages/local-daemon/dist; in a copied or zipped
 * install it may sit deeper, in node_modules/@hivelink/local-daemon/dist. Walking
 * up handles both.
 */
export function findConfigFile(start = dirname(fileURLToPath(import.meta.url))): string | undefined {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "config", "firebase.public.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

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
  else {
    const file = findConfigFile();
    if (file) text = readFileSync(file, "utf8");
  }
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
