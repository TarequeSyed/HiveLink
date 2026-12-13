// Dashboard preview with DEMO data, for checking the UI. Not product logic.
// Starts an in-memory server, two simulated machines (daemons) in temp folders,
// seeds a room with members, sessions, a brief, decisions and messages, then
// screenshots the dashboard in the system's Microsoft Edge (no browser download).
// Usage: node scripts/dashboard-preview.mjs [outDir]
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { buildServer, MemoryStore, TestIdentityVerifier } from "../apps/server/dist/index.js";
import { CredentialStore, Daemon, daemonClientFor, writeProjectConfig } from "../packages/local-daemon/dist/index.js";

const outDir = process.argv[2] ?? join(process.cwd(), ".hivelink", "shots");
mkdirSync(outDir, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), "hivelink-preview-"));
const store = new MemoryStore();
const app = await buildServer({ identity: new TestIdentityVerifier(), store });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${app.server.address().port}`;
const user = (uid, name) => ({ authorization: `Bearer ${TestIdentityVerifier.token(uid, name)}` });
const inject = async (o) => {
  const r = await app.inject(o);
  if (r.statusCode >= 300) throw new Error(`${o.url} ${r.statusCode} ${r.body}`);
  return r.json();
};

const room = await inject({ method: "POST", url: "/v1/rooms", headers: user("ada", "Ada"), payload: { requestId: "preview-room-1", name: "Marklab", repo: { remote: "github.com/acme/marklab" } } });
const inv = await inject({ method: "POST", url: `/v1/rooms/${room.roomId}/invites`, headers: user("ada", "Ada"), payload: { maxUses: 10, ttlMinutes: 240 } });
for (const [uid, name] of [["bo", "Bo"], ["cy", "Cyrus"]]) {
  await inject({ method: "POST", url: "/v1/join", headers: user(uid, name), payload: { code: inv.code, repo: { remote: "github.com/acme/marklab" } } });
}
const sess = async (uid, name, label) => inject({ method: "POST", url: `/v1/rooms/${room.roomId}/sessions`, headers: user(uid, name), payload: { label, client: "antigravity" } });
const ada = await sess("ada", "Ada", "ADA-LAPTOP / marklab");
const bo = await sess("bo", "Bo", "BO-PC / marklab");
await sess("cy", "Cyrus", "CY-MAC / marklab");
const boTablet = await sess("bo", "Bo", "BO-TABLET / marklab");

async function machine(name, s) {
  const home = join(dir, `${name}-home`);
  const ws = join(dir, `${name}-ws`);
  mkdirSync(ws, { recursive: true });
  writeProjectConfig(ws, { format_version: 1, serverUrl: url, roomId: room.roomId, project: "Marklab" });
  new CredentialStore(home).setSession({ serverUrl: url, roomId: room.roomId, roomName: "Marklab", sessionId: s.sessionId, token: s.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
  const d = new Daemon({ home, port: 0, heartbeatMs: 1000 });
  const info = await d.start();
  return { d, info, ws, client: daemonClientFor(info, ws) };
}
const A = await machine("ada", ada);
const B = await machine("bo", bo);
await new Promise((r) => setTimeout(r, 1500));
await A.client.heartbeat("planning the users API");
await B.client.heartbeat("implementing login screen");
await inject({ method: "POST", url: "/v1/heartbeat", headers: { authorization: `Bearer ${boTablet.token}` }, payload: {} });

await A.client.putBrief({ requestId: "preview-brief-1", baseVersion: 0, text: "Marklab is a marking app for teachers. Teachers upload assignments, students submit work, and teachers grade with rubrics.\n\nStack: Next.js frontend, Fastify API, Postgres. Auth with Google sign-in. Ship the MVP by Sunday's demo." });
const dec = [
  ["IDs are strings", "Every shared identifier (userId, courseId, submissionId) is a string UUID in APIs, tables and the frontend.", "Avoids int/string mismatches between the API and the client.", ["api", "frontend", "db"]],
  ["camelCase for shared fields", "JSON payloads and TypeScript types use camelCase. Database columns use snake_case, mapped in one place.", undefined, ["api", "frontend"]],
  ["Roles: admin, teacher, student", "The role enum is exactly admin | teacher | student. No other values.", "Keeps authorization checks consistent across modules.", ["auth", "api"]],
  ["Errors use { code, message }", "API errors return HTTP status plus { code, message }. Codes are SCREAMING_SNAKE_CASE.", undefined, ["api"]],
];
for (const [i, [title, summary, rationale, affects]] of dec.entries()) {
  await (i % 2 ? B : A).client.putDecision({ requestId: `preview-dec-${i}`, title, summary, ...(rationale ? { rationale } : {}), affects });
}
await B.client.putDecision({ requestId: "preview-dec-up", id: "DEC-001", baseVersion: 1, title: "IDs are strings", summary: "Every shared identifier is a string UUID v7 in APIs, tables and the frontend.", affects: ["api", "frontend", "db"] });
await A.client.post({ requestId: "preview-msg-1", kind: "message", body: "Backend: GET /api/users/{userId} is ready on my branch." });
await B.client.post({ requestId: "preview-msg-2", kind: "message", body: "Frontend is wired to it. Using the User type from DEC-001." });

const reg = (c) => fetch(`http://127.0.0.1:${c.info.port}/local/register`, { method: "POST", headers: { authorization: `Bearer ${c.info.token}`, "content-type": "application/json" }, body: JSON.stringify({ workspace: c.ws, publicUrl: "https://marklab-demo.trycloudflare.com" }) });
await reg(A);
await new Promise((r) => setTimeout(r, 1500));
const dash = await (await fetch(`http://127.0.0.1:${A.info.port}/local/dashboard`, { method: "POST", headers: { authorization: `Bearer ${A.info.token}`, "content-type": "application/json" }, body: JSON.stringify({ port: 0 }) })).json();

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1480, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto(dash.loginUrl);
await page.waitForSelector("text=People and their agents", { timeout: 15000 });
await page.waitForTimeout(1800);
await page.screenshot({ path: join(outDir, "1-overview.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "memory"));
await page.waitForSelector("text=Project brief", { timeout: 10000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: join(outDir, "2-memory.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "activity"));
await page.waitForSelector("text=Room activity", { timeout: 10000 });
await page.waitForTimeout(1000);
await page.screenshot({ path: join(outDir, "3-activity.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "tasks"));
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "4-locked.png") });
await page.setViewportSize({ width: 420, height: 900 });
await page.evaluate(() => (window.location.hash = "overview"));
await page.waitForTimeout(1500);
await page.screenshot({ path: join(outDir, "5-mobile.png"), fullPage: true });
const overflow = await page.evaluate(() => {
  const w = document.documentElement.clientWidth;
  const out = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.right > w + 1 && r.width > 0 && !el.closest(".overflow-x-auto")) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 70)} right=${Math.round(r.right)}`);
  }
  return { viewport: w, scrollWidth: document.documentElement.scrollWidth, offenders: out.slice(0, 8) };
});
console.log("MOBILE_OVERFLOW", JSON.stringify(overflow));
// Offline state: stop the server, wait for the banner.
await page.setViewportSize({ width: 1480, height: 1000 });
await app.close();
await page.waitForSelector("text=The host is unreachable", { timeout: 20000 });
await page.waitForTimeout(800);
await page.screenshot({ path: join(outDir, "6-offline.png") });
console.log(JSON.stringify({ shots: outDir, pageErrors: errors }));
await browser.close();
await A.d.stop();
await B.d.stop();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
process.exit(0);
