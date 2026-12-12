import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { HiveLinkError } from "@hivelink/protocol";
import type { CredentialStore, FirebaseProfile } from "./credentials.js";
import { googleProfileKey, type PublicFirebase } from "./firebase-public.js";

const FIREBASE_JS = "13.5.0";

interface TokenResult {
  idToken: string;
  refreshToken: string;
  expiresIn: number;
  uid: string;
}

/** Exchanges a refresh token for a fresh ID token; also proves the refresh token is valid for this project. */
export async function refreshWith(authBase: string, apiKey: string, refreshToken: string, fetchImpl: typeof fetch = fetch): Promise<TokenResult> {
  const tokenBase = authBase.startsWith("https://identitytoolkit.googleapis.com") ? "https://securetoken.googleapis.com" : `${authBase}/securetoken.googleapis.com`;
  const res = await fetchImpl(`${tokenBase}/v1/token?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new HiveLinkError("OFFLINE", "Cannot reach Google's token service");
  });
  if (!res.ok) throw new HiveLinkError("UNAUTHENTICATED", `Sign-in could not be confirmed (HTTP ${res.status})`);
  const b = (await res.json()) as { id_token: string; refresh_token: string; expires_in: string; user_id: string };
  return { idToken: b.id_token, refreshToken: b.refresh_token, expiresIn: Number(b.expires_in), uid: b.user_id };
}

function saveGoogle(store: CredentialStore, cfg: PublicFirebase, t: TokenResult, displayName: string, email: string | undefined): FirebaseProfile {
  const p: FirebaseProfile = {
    kind: "firebase",
    uid: t.uid,
    displayName,
    ...(email ? { email } : {}),
    refreshToken: t.refreshToken,
    idToken: t.idToken,
    idTokenExpiresAt: Date.now() + t.expiresIn * 1000,
    authBase: cfg.authBase,
    apiKey: cfg.apiKey,
  };
  store.setProfile(googleProfileKey(cfg.projectId), p);
  return p;
}

/** Emulator only: signs in a fake Google account, for automated tests. */
export async function emulatorGoogleLogin(cfg: PublicFirebase, store: CredentialStore, email: string, displayName: string): Promise<FirebaseProfile> {
  if (!cfg.emulator) throw new HiveLinkError("FORBIDDEN", "--email sign-in only works with the Firebase emulator");
  const fake = JSON.stringify({ sub: `emu-${Buffer.from(email.toLowerCase()).toString("hex").slice(0, 24)}`, email, email_verified: true, name: displayName });
  const res = await fetch(`${cfg.authBase}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${cfg.apiKey}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(fake)}&providerId=google.com`, requestUri: "http://localhost", returnSecureToken: true }),
  });
  if (!res.ok) throw new HiveLinkError("UNAUTHENTICATED", `Emulator sign-in failed (HTTP ${res.status})`);
  const b = (await res.json()) as { idToken: string; refreshToken: string; expiresIn: string; localId: string; displayName?: string };
  return saveGoogle(store, cfg, { idToken: b.idToken, refreshToken: b.refreshToken, expiresIn: Number(b.expiresIn), uid: b.localId }, b.displayName ?? displayName, email);
}

const page = (cfg: PublicFirebase, state: string) => {
  const conf = JSON.stringify({ apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId }).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><title>HiveLink sign-in</title></head>
<body style="font-family:system-ui,sans-serif;max-width:460px;margin:64px auto;line-height:1.5">
<h2>Sign in to HiveLink</h2>
<p>This signs this computer in to HiveLink with your Google account. Only your name, email and a sign-in token are sent back to the HiveLink command on this computer.</p>
<button id="go" style="font-size:16px;padding:10px 18px">Sign in with Google</button>
<p id="msg"></p>
<script type="module">
import { initializeApp } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS}/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup } from "https://www.gstatic.com/firebasejs/${FIREBASE_JS}/firebase-auth.js";
const auth = getAuth(initializeApp(${conf}));
const msg = document.getElementById("msg");
document.getElementById("go").onclick = async () => {
  msg.textContent = "Waiting for Google...";
  try {
    const { user } = await signInWithPopup(auth, new GoogleAuthProvider());
    const res = await fetch("/callback", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: ${JSON.stringify(state)}, uid: user.uid, displayName: user.displayName || "", email: user.email || "", refreshToken: user.refreshToken }) });
    msg.textContent = res.ok ? "Signed in. You can close this tab and go back to the terminal." : "HiveLink rejected the sign-in: " + (await res.text());
  } catch (e) { msg.textContent = "Sign-in failed: " + (e && e.message ? e.message : e); }
};
</script></body></html>`;
};

function readBody(req: IncomingMessage, max = 16 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c: Buffer) => {
      data += c.toString("utf8");
      if (data.length > max) reject(new Error("too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

/**
 * Browser Google sign-in. Serves a one-time page on localhost (an authorized
 * domain in every Firebase project), which runs the Firebase JS SDK popup and
 * posts the result back. The callback requires the random `state`, a localhost
 * Host and same-origin request. The refresh token is then confirmed with Google
 * before it is stored.
 */
export async function browserGoogleLogin(
  cfg: PublicFirebase,
  store: CredentialStore,
  opts: { open: (url: string) => void; timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<FirebaseProfile> {
  const state = randomBytes(16).toString("hex");
  let port = 0;
  const servers: Server[] = [];
  const result = await new Promise<{ uid: string; displayName: string; email: string; refreshToken: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new HiveLinkError("UNAUTHENTICATED", "Sign-in timed out")), opts.timeoutMs ?? 5 * 60_000);
    const handler = (req: IncomingMessage, res: ServerResponse) => {
      const okHost = req.headers.host === `localhost:${port}` || req.headers.host === `127.0.0.1:${port}`;
      if (!okHost) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      if (req.method === "GET" && url.pathname === "/login" && url.searchParams.get("state") === state) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end(page(cfg, state));
        return;
      }
      if (req.method === "POST" && url.pathname === "/callback") {
        const origin = req.headers.origin;
        if (origin && origin !== `http://localhost:${port}` && origin !== `http://127.0.0.1:${port}`) {
          res.writeHead(403).end("bad origin");
          return;
        }
        void readBody(req)
          .then((text) => {
            const b = JSON.parse(text) as { state?: string; uid?: string; displayName?: string; email?: string; refreshToken?: string };
            if (b.state !== state || !b.uid || !b.refreshToken) {
              res.writeHead(400).end("invalid sign-in response");
              return;
            }
            res.writeHead(200).end("ok");
            clearTimeout(timer);
            resolve({ uid: b.uid, displayName: b.displayName ?? "", email: b.email ?? "", refreshToken: b.refreshToken });
          })
          .catch(() => res.writeHead(400).end("invalid body"));
        return;
      }
      res.writeHead(404).end();
    };
    const v4 = createServer(handler);
    servers.push(v4);
    v4.listen(0, "127.0.0.1", () => {
      const a = v4.address();
      port = typeof a === "object" && a ? a.port : 0;
      // "localhost" may resolve to ::1 first in some browsers; listen there too if possible.
      const v6 = createServer(handler);
      v6.on("error", () => undefined);
      v6.listen(port, "::1", () => servers.push(v6));
      opts.open(`http://localhost:${port}/login?state=${state}`);
    });
  }).finally(() => {
    for (const s of servers) s.close();
  });
  const t = await refreshWith(cfg.authBase, cfg.apiKey, result.refreshToken, opts.fetchImpl);
  if (t.uid !== result.uid) throw new HiveLinkError("UNAUTHENTICATED", "Sign-in response did not match the account");
  return saveGoogle(store, cfg, t, result.displayName || result.email.split("@")[0] || "user", result.email || undefined);
}
