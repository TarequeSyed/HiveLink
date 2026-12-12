import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import type { ServerConfig } from "@hivelink/protocol";

export interface VerifiedUser {
  uid: string;
  displayName: string;
}

/** Verifies a human user's credential (a Firebase ID token in production). */
export interface IdentityVerifier {
  readonly mode: ServerConfig["authMode"];
  verify(idToken: string): Promise<VerifiedUser | undefined>;
  publicConfig(): Omit<ServerConfig, "protocolVersion" | "authMode">;
  close(): Promise<void>;
}

function displayNameFrom(claims: { name?: unknown; email?: unknown; uid: string }): string {
  if (typeof claims.name === "string" && claims.name.trim()) return claims.name.trim().slice(0, 80);
  if (typeof claims.email === "string" && claims.email.includes("@")) return claims.email.split("@")[0]!.slice(0, 80);
  return claims.uid.slice(0, 12);
}

export interface FirebaseIdentityOptions {
  projectId: string;
  /** Public web API key (not a secret). Required for production sign-in by clients. */
  apiKey?: string;
  /** Set when FIREBASE_AUTH_EMULATOR_HOST is configured. Development only. */
  authEmulatorUrl?: string;
}

/** Verifies Firebase ID tokens with the Admin SDK (works against the Auth emulator too). */
export class FirebaseIdentityVerifier implements IdentityVerifier {
  readonly mode: ServerConfig["authMode"];
  private readonly app: App;
  private readonly auth: Auth;

  constructor(private readonly opts: FirebaseIdentityOptions) {
    this.mode = opts.authEmulatorUrl ? "emulator" : "firebase";
    this.app = initializeApp({ projectId: opts.projectId }, `hivelink-auth-${randomUUID()}`);
    this.auth = getAuth(this.app);
  }

  async verify(idToken: string): Promise<VerifiedUser | undefined> {
    try {
      const decoded = await this.auth.verifyIdToken(idToken);
      return { uid: decoded.uid, displayName: displayNameFrom(decoded) };
    } catch {
      return undefined;
    }
  }

  publicConfig() {
    return {
      firebaseProjectId: this.opts.projectId,
      ...(this.opts.apiKey ? { firebaseApiKey: this.opts.apiKey } : {}),
      ...(this.opts.authEmulatorUrl ? { authEmulatorUrl: this.opts.authEmulatorUrl } : {}),
    };
  }

  close() {
    return deleteApp(this.app);
  }
}

/**
 * TEST ONLY. Accepts `test-id:<uid>:<display name>`. It can only be enabled by
 * constructing it in code; no environment variable or CLI flag turns it on.
 */
export class TestIdentityVerifier implements IdentityVerifier {
  readonly mode = "test" as const;
  private readonly revoked = new Set<string>();

  static token(uid: string, displayName: string): string {
    return `test-id:${uid}:${displayName}`;
  }

  /** Simulates a revoked or expired human credential. */
  revoke(token: string) {
    this.revoked.add(token);
  }

  verify(idToken: string) {
    if (this.revoked.has(idToken)) return Promise.resolve(undefined);
    const m = /^test-id:([A-Za-z0-9_-]{1,64}):(.{1,80})$/.exec(idToken);
    return Promise.resolve(m?.[1] && m[2] ? { uid: m[1], displayName: m[2] } : undefined);
  }

  publicConfig() {
    return {};
  }

  close() {
    return Promise.resolve();
  }
}
