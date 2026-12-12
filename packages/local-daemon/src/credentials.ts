import { z } from "zod";
import { homeFiles, readJson, writeJsonAtomic } from "./files.js";

const FirebaseProfileSchema = z.object({
  kind: z.literal("firebase"),
  uid: z.string(),
  displayName: z.string(),
  email: z.string().optional(),
  refreshToken: z.string(),
  idToken: z.string(),
  idTokenExpiresAt: z.number(),
  authBase: z.string(),
  apiKey: z.string(),
});
/** Host mode (Phase 2b Step 1): an account credential issued by the host's server. */
const LocalProfileSchema = z.object({
  kind: z.literal("local"),
  uid: z.string(),
  displayName: z.string(),
  accountToken: z.string(),
  serverId: z.string(),
});
const ProfileSchema = z.preprocess(
  // Profiles written before host mode have no `kind`; they are Firebase profiles.
  (v) => (v && typeof v === "object" && !("kind" in v) ? { ...v, kind: "firebase" } : v),
  z.discriminatedUnion("kind", [FirebaseProfileSchema, LocalProfileSchema]),
);
export type Profile = z.infer<typeof ProfileSchema>;
export type FirebaseProfile = z.infer<typeof FirebaseProfileSchema>;
export type LocalProfile = z.infer<typeof LocalProfileSchema>;

const SessionCredSchema = z.object({
  serverUrl: z.string(),
  roomId: z.string(),
  roomName: z.string(),
  sessionId: z.string(),
  token: z.string(),
  expiresAt: z.string(),
  /** Set when the server reported the session revoked. The daemon does not silently recreate it. */
  revoked: z.boolean().default(false),
});
export type SessionCred = z.infer<typeof SessionCredSchema>;

const CredentialsSchema = z.object({
  version: z.literal(1),
  profiles: z.record(z.string(), ProfileSchema).default({}),
  sessions: z.record(z.string(), SessionCredSchema).default({}),
});
export type Credentials = z.infer<typeof CredentialsSchema>;

export const bindingKey = (serverUrl: string, roomId: string) => `${normalizeServerUrl(serverUrl)}|${roomId}`;
export const normalizeServerUrl = (u: string) => u.replace(/\/+$/, "");

/**
 * Local credential store (credentials.json, mode 0600). Holds the Firebase refresh
 * token per server and the agent session token per room. Never written into a
 * repository. Each update re-reads the file and changes one key, so the CLI and
 * the daemon do not overwrite each other's unrelated entries.
 */
export class CredentialStore {
  readonly path: string;
  constructor(home: string) {
    this.path = homeFiles(home).credentials;
  }

  read(): Credentials {
    const parsed = CredentialsSchema.safeParse(readJson(this.path) ?? { version: 1 });
    return parsed.success ? parsed.data : { version: 1, profiles: {}, sessions: {} };
  }

  private update(fn: (c: Credentials) => void): Credentials {
    const c = this.read();
    fn(c);
    writeJsonAtomic(this.path, c, true);
    return c;
  }

  profile(serverUrl: string): Profile | undefined {
    return this.read().profiles[normalizeServerUrl(serverUrl)];
  }
  /** The Google sign-in profile (stored under "google:<projectId>"), if any. */
  googleProfile(): Profile | undefined {
    const k = this.googleProfileKey();
    return k ? this.read().profiles[k] : undefined;
  }
  googleProfileKey(): string | undefined {
    return Object.keys(this.read().profiles).find((k) => k.startsWith("google:"));
  }
  setProfile(serverUrl: string, p: Profile) {
    this.update((c) => (c.profiles[normalizeServerUrl(serverUrl)] = p));
  }
  removeProfile(serverUrl: string) {
    const s = normalizeServerUrl(serverUrl);
    this.update((c) => {
      delete c.profiles[s];
      for (const [k, v] of Object.entries(c.sessions)) if (normalizeServerUrl(v.serverUrl) === s) delete c.sessions[k];
    });
  }

  session(serverUrl: string, roomId: string): SessionCred | undefined {
    return this.read().sessions[bindingKey(serverUrl, roomId)];
  }
  sessions(): SessionCred[] {
    return Object.values(this.read().sessions);
  }
  setSession(cred: SessionCred) {
    this.update((c) => (c.sessions[bindingKey(cred.serverUrl, cred.roomId)] = cred));
  }
  markRevoked(serverUrl: string, roomId: string) {
    this.update((c) => {
      const s = c.sessions[bindingKey(serverUrl, roomId)];
      if (s) s.revoked = true;
    });
  }
  removeSession(serverUrl: string, roomId: string) {
    this.update((c) => delete c.sessions[bindingKey(serverUrl, roomId)]);
  }
  /** Moves the profile and every room session from one server URL to another (same server, new address). */
  rebind(oldUrl: string, newUrl: string) {
    const from = normalizeServerUrl(oldUrl);
    const to = normalizeServerUrl(newUrl);
    this.update((c) => {
      const p = c.profiles[from];
      if (p) {
        c.profiles[to] = p;
        delete c.profiles[from];
      }
      for (const [k, s] of Object.entries(c.sessions)) {
        if (normalizeServerUrl(s.serverUrl) !== from) continue;
        delete c.sessions[k];
        c.sessions[bindingKey(to, s.roomId)] = { ...s, serverUrl: to };
      }
    });
  }
}
