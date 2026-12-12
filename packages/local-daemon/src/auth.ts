import { createHash, randomBytes } from "node:crypto";
import { HiveLinkError, ServerConfigSchema, verifyIdentityProof, type ServerConfig } from "@hivelink/protocol";
import type { CredentialStore, FirebaseProfile, Profile } from "./credentials.js";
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
): Promise<FirebaseProfile> {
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
  const profile: FirebaseProfile = {
    kind: "firebase",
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
  // A server-specific profile (host-mode account or emulator login) wins; otherwise the Google sign-in.
  const p = store.profile(serverUrl) ?? store.googleProfile();
  const key = store.profile(serverUrl) ? serverUrl : store.googleProfileKey();
  if (!p) throw new HiveLinkError("UNAUTHENTICATED", `Not signed in to ${serverUrl}. Run: hivelink join <link> (host mode) or hivelink login --server ${serverUrl}`);
  if (p.kind === "local") return p.accountToken;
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
  store.setProfile(key ?? serverUrl, {
    ...p,
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    idTokenExpiresAt: Date.now() + Number(body.expires_in) * 1000,
  });
  return body.id_token;
}


/**
 * Host mode: creates an account on the host's server using a valid invite code
 * (not consumed) and stores the account credential locally.
 */
export async function createHostAccount(
  serverUrl: string,
  code: string,
  displayName: string,
  store: CredentialStore,
  fetchImpl: typeof fetch = fetch,
): Promise<Profile> {
  const cfg = await fetchServerConfig(serverUrl, fetchImpl);
  if (cfg.authMode !== "local" || !cfg.serverId) throw new HiveLinkError("INVALID_INPUT", "This server is not a HiveLink host-mode server.");
  // Pin the server identity on first contact: it must hold the key behind its serverId.
  await verifySameServer(serverUrl, cfg.serverId, fetchImpl);
  let res: Response;
  try {
    res = await fetchImpl(`${normalizeServerUrl(serverUrl)}/v1/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName, code }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HiveLinkError("OFFLINE", `Cannot reach HiveLink server at ${serverUrl}`);
  }
  const body = (await res.json().catch(() => ({}))) as { uid?: string; token?: string; code?: string; message?: string };
  if (!res.ok || !body.uid || !body.token) {
    throw new HiveLinkError(res.status === 404 ? "NOT_FOUND" : res.status === 429 ? "RATE_LIMITED" : "INTERNAL", body.message ?? `Account creation failed (HTTP ${res.status})`);
  }
  const profile: Profile = { kind: "local", uid: body.uid, displayName, accountToken: body.token, serverId: cfg.serverId };
  store.setProfile(serverUrl, profile);
  return profile;
}

/**
 * Before sending credentials to a new address of a host-mode server, requires the
 * server to sign a fresh random nonce with the key whose fingerprint is the
 * serverId this machine pinned at join time. A different server cannot pass
 * this, even if it claims the same serverId.
 */
export async function verifySameServer(newUrl: string, expectedServerId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const nonce = randomBytes(24).toString("base64url");
  let proof: { serverId?: unknown; publicKey?: unknown; signature?: unknown } = {};
  try {
    const res = await fetchImpl(`${normalizeServerUrl(newUrl)}/v1/identity?nonce=${nonce}`, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) proof = (await res.json()) as typeof proof;
  } catch {
    throw new HiveLinkError("OFFLINE", `Cannot reach ${newUrl}`);
  }
  if (!verifyIdentityProof(proof, nonce, expectedServerId)) {
    throw new HiveLinkError("FORBIDDEN", `The server at ${newUrl} is not the same HiveLink server (identity proof failed). Credentials were not sent.`);
  }
}