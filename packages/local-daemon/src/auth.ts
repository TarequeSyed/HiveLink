import { createHash } from "node:crypto";
import { HiveLinkError, ServerConfigSchema, type ServerConfig } from "@hivelink/protocol";
import type { CredentialStore, Profile } from "./credentials.js";
import { normalizeServerUrl } from "./credentials.js";

const PROD_IDENTITY = "https://identitytoolkit.googleapis.com";
const PROD_SECURETOKEN = "https://securetoken.googleapis.com";
/** The Auth emulator accepts any API key. */
const EMULATOR_API_KEY = "emulator-api-key";

export async function fetchServerConfig(serverUrl: string, fetchImpl: typeof fetch = fetch): Promise<ServerConfig> {
  let res: Response;
  try {
    res = await fetchImpl(`${normalizeServerUrl(serverUrl)}/v1/config`, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new HiveLinkError("OFFLINE", `Cannot reach HiveLink server at ${serverUrl}`);
  }
  if (!res.ok) throw new HiveLinkError("INTERNAL", `Server config request failed (HTTP ${res.status})`);
  return ServerConfigSchema.parse(await res.json());
}

interface IdpResponse {
  idToken: string;
  refreshToken: string;
  expiresIn: string;
  localId: string;
  email?: string;
  displayName?: string;
}

/**
 * Development sign-in against the Firebase Auth emulator. The emulator accepts an
 * unsigned Google credential, so this creates or reuses a fake Google account for
 * the email. It refuses to run against a production server.
 */
export async function emulatorGoogleSignIn(
  serverUrl: string,
  email: string,
  displayName: string,
  store: CredentialStore,
  fetchImpl: typeof fetch = fetch,
): Promise<Profile> {
  const cfg = await fetchServerConfig(serverUrl, fetchImpl);
  if (cfg.authMode !== "emulator" || !cfg.authEmulatorUrl) {
    throw new HiveLinkError(
      "FORBIDDEN",
      cfg.authMode === "firebase"
        ? "This server uses production Firebase Auth. Browser Google sign-in for production projects is not implemented yet."
        : "This server does not support CLI sign-in.",
    );
  }
  const base = cfg.authEmulatorUrl.replace(/\/+$/, "");
  const sub = `emu-${createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 20)}`;
  const fakeGoogleIdToken = JSON.stringify({ sub, email, email_verified: true, name: displayName });
  const res = await fetchImpl(`${base}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${EMULATOR_API_KEY}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      postBody: `id_token=${encodeURIComponent(fakeGoogleIdToken)}&providerId=google.com`,
      requestUri: "http://localhost",
      returnSecureToken: true,
      returnIdpCredential: true,
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new HiveLinkError("OFFLINE", `Cannot reach the Auth emulator at ${base}`);
  });
  if (!res.ok) throw new HiveLinkError("UNAUTHENTICATED", `Emulator sign-in failed (HTTP ${res.status})`);
  const body = (await res.json()) as IdpResponse;
  const profile: Profile = {
    uid: body.localId,
    displayName: body.displayName ?? displayName,
    email: body.email ?? email,
    refreshToken: body.refreshToken,
    idToken: body.idToken,
    idTokenExpiresAt: Date.now() + Number(body.expiresIn) * 1000,
    authBase: base,
    apiKey: EMULATOR_API_KEY,
  };
  store.setProfile(serverUrl, profile);
  return profile;
}

/** Returns a valid Firebase ID token for the server, refreshing it if it expires within 2 minutes. */
export async function freshIdToken(serverUrl: string, store: CredentialStore, fetchImpl: typeof fetch = fetch): Promise<string> {
  const p = store.profile(serverUrl);
  if (!p) throw new HiveLinkError("UNAUTHENTICATED", `Not signed in to ${serverUrl}. Run: hivelink login --server ${serverUrl}`);
  if (p.idTokenExpiresAt - Date.now() > 120_000) return p.idToken;
  const tokenBase = p.authBase === PROD_IDENTITY ? PROD_SECURETOKEN : `${p.authBase}/securetoken.googleapis.com`;
  const res = await fetchImpl(`${tokenBase}/v1/token?key=${encodeURIComponent(p.apiKey)}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: p.refreshToken }).toString(),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new HiveLinkError("OFFLINE", "Cannot reach the authentication service to refresh the sign-in");
  });
  if (!res.ok) throw new HiveLinkError("UNAUTHENTICATED", "Sign-in expired or was revoked. Run: hivelink login");
  const body = (await res.json()) as { id_token: string; refresh_token: string; expires_in: string };
  store.setProfile(serverUrl, {
    ...p,
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    idTokenExpiresAt: Date.now() + Number(body.expires_in) * 1000,
  });
  return body.id_token;
}
