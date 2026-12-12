import { z } from "zod";
import { homeFiles, readJson, writeJsonAtomic } from "./files.js";

const ProfileSchema = z.object({
  uid: z.string(),
  displayName: z.string(),
  email: z.string().optional(),
  refreshToken: z.string(),
  idToken: z.string(),
  idTokenExpiresAt: z.number(),
  authBase: z.string(),
  apiKey: z.string(),
});
export type Profile = z.infer<typeof ProfileSchema>;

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
}
