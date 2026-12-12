/**
 * The local browser sign-in flow, with Google's token service mocked. The real
 * Google popup is not exercised here (it needs a person and a browser).
 */
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { browserGoogleLogin, CredentialStore, renderLoginPage, type PublicFirebase } from "@hivelink/local-daemon";

const cfg: PublicFirebase = {
  apiKey: "test-api-key-123456",
  authDomain: "example.firebaseapp.com",
  projectId: "example-project",
  authBase: "https://identitytoolkit.googleapis.com",
  firestoreBase: "https://firestore.googleapis.com/v1",
  emulator: false,
};

/** Mock of securetoken.googleapis.com: accepts exactly one refresh token. */
const tokenService = (uid: string): typeof fetch => (url, init) => {
  const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
  expect(url instanceof Request ? url.url : url.toString()).toBe("https://securetoken.googleapis.com/v1/token?key=test-api-key-123456");
  if (body.get("refresh_token") !== "good-refresh-token") return Promise.resolve(new Response("{}", { status: 400 }));
  return Promise.resolve(new Response(JSON.stringify({ id_token: "id-token", refresh_token: "rotated-refresh", expires_in: "3600", user_id: uid }), { status: 200 }));
};

function raw(port: number, method: string, path: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => (text += c.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("browser Google sign-in (local page and callback)", () => {
  it("renders the HiveLink page with only public config and a Google button", () => {
    const html = renderLoginPage(cfg, "abc123");
    expect(html).toContain("Sign in to HiveLink");
    expect(html).toContain("Continue with Google");
    expect(html).toContain("One shared mind.");
    expect(html).toContain('"projectId":"example-project"');
    expect(html).toContain('"abc123"');
    expect(html).not.toMatch(/type="password"|Apple/);
    // Untrusted-looking values cannot break out of the script element.
    expect(renderLoginPage({ ...cfg, projectId: "</script><script>alert(1)</script>" }, "s")).not.toContain("</script><script>alert(1)");
  });

  it("accepts only a callback with the right state, host and origin, then confirms the token with Google", async () => {
    const home = mkdtempSync(join(tmpdir(), "hivelink-login-"));
    const store = new CredentialStore(home);
    let probes: { status: number }[] = [];
    const done = browserGoogleLogin(cfg, store, {
      fetchImpl: tokenService("uid-1"),
      timeoutMs: 10_000,
      open: (url) => {
        void (async () => {
          const u = new URL(url);
          const port = Number(u.port);
          const state = u.searchParams.get("state") ?? "";
          const page = await raw(port, "GET", `${u.pathname}${u.search}`, { host: `localhost:${port}` });
          expect(page.status).toBe(200);
          expect(page.text).toContain("Continue with Google");
          const post = (headers: Record<string, string>, payload: unknown) =>
            raw(port, "POST", "/callback", { host: `localhost:${port}`, "content-type": "application/json", ...headers }, JSON.stringify(payload));
          probes = [
            await raw(port, "GET", "/login?state=wrong", { host: `localhost:${port}` }),
            await raw(port, "GET", u.pathname + u.search, { host: "evil.example" }),
            await post({ origin: "https://evil.example" }, { state, uid: "uid-1", refreshToken: "good-refresh-token" }),
            await post({ origin: `http://localhost:${port}` }, { state: "wrong", uid: "uid-1", refreshToken: "good-refresh-token" }),
          ];
          await post({ origin: `http://localhost:${port}` }, { state, uid: "uid-1", displayName: "Ada", email: "ada@example.com", refreshToken: "good-refresh-token" });
        })();
      },
    });
    const profile = await done;
    expect(probes.map((p) => p.status)).toEqual([404, 403, 403, 400]);
    expect(profile).toMatchObject({ kind: "firebase", uid: "uid-1", displayName: "Ada", email: "ada@example.com", refreshToken: "rotated-refresh" });
    expect(store.googleProfile()?.uid).toBe("uid-1");
  });

  it("refuses a sign-in whose token belongs to a different account", async () => {
    const store = new CredentialStore(mkdtempSync(join(tmpdir(), "hivelink-login-")));
    const done = browserGoogleLogin(cfg, store, {
      fetchImpl: tokenService("someone-else"),
      timeoutMs: 10_000,
      open: (url) => {
        const u = new URL(url);
        const port = Number(u.port);
        void raw(port, "POST", "/callback", { host: `localhost:${port}`, "content-type": "application/json" }, JSON.stringify({ state: u.searchParams.get("state"), uid: "uid-1", refreshToken: "good-refresh-token" }));
      },
    });
    await expect(done).rejects.toThrow(/did not match/);
    expect(store.googleProfile()).toBeUndefined();
  });
});
