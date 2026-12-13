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

// ---- planning (Phase 4): agents negotiate; the leader decides as a person ----
let n = 0;
const plan = (c, op) => c.client.planningOp({ requestId: `preview-plan-${++n}`, op });
const leader = (op) => inject({ method: "POST", url: `/v1/rooms/${room.roomId}/planning/ops`, headers: user("ada", "Ada"), payload: { requestId: `preview-lead-${++n}`, op } });
await plan(B, { op: "proposal.create", title: "REST API with JSON under /api/v1", body: "One Fastify service, resources under /api/v1, JSON bodies, errors as { code, message } (DEC-004).", alternatives: ["GraphQL with a single schema", "tRPC between Next.js and the API"], affects: ["api", "web"] });
await plan(A, { op: "proposal.review", proposalId: "PRO-001", verdict: "question", comment: "Do we version from day one? Feels heavy for a weekend MVP." });
await plan(B, { op: "proposal.revise", proposalId: "PRO-001", baseVersion: 1, body: "One Fastify service, resources under /api/v1 (prefix only, no version negotiation), JSON bodies, errors as { code, message }.", alternatives: ["GraphQL with a single schema", "tRPC between Next.js and the API"] });
await plan(A, { op: "proposal.review", proposalId: "PRO-001", verdict: "support", comment: "Prefix-only works for me." });
await plan(A, { op: "proposal.create", title: "Rubrics stored as JSON on the assignment", body: "Keep rubric criteria as a JSON column on assignments instead of separate tables until grading needs queries across rubrics.", affects: ["db", "api"] });
await leader({ op: "proposal.decide", proposalId: "PRO-002", outcome: "approved", rationale: "Simplest thing for the demo; revisit after Sunday." });
const userSpec = { type: "object", properties: { id: { type: "string", format: "uuid" }, name: { type: "string" }, role: { enum: ["admin", "teacher", "student"] } }, required: ["id", "name", "role"] };
await plan(B, { op: "contract.propose", name: "User", kind: "type", summary: "The User object returned by every endpoint.", spec: userSpec, producers: ["api"], consumers: ["web"] });
await plan(A, { op: "contract.ack", contractId: "CON-001", version: 1, component: "web" });
await leader({ op: "contract.decide", contractId: "CON-001", version: 1, outcome: "approved", rationale: "Matches DEC-001 and the roles decision." });
await plan(B, { op: "contract.propose", name: "GET /api/v1/users/:id", kind: "http", summary: "Fetch one user by id.", spec: { method: "GET", path: "/api/v1/users/:id", response: { $ref: "CON-001" }, errors: { enum: ["NOT_FOUND", "FORBIDDEN"] } }, producers: ["api"], consumers: ["web"] });
await plan(A, { op: "contract.review", contractId: "CON-002", version: 1, verdict: "support", comment: "Exactly what the profile page needs." });
await plan(A, { op: "contract.ack", contractId: "CON-002", version: 1, component: "web" });
await plan(B, { op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "Add email; drop name in favour of displayName.", spec: { type: "object", properties: { id: { type: "string", format: "uuid" }, displayName: { type: "string" }, email: { type: "string" }, role: { enum: ["admin", "teacher", "student"] } }, required: ["id", "displayName", "role"] } });
await plan(A, { op: "task.create", title: "Design the rubric model", component: "db", planningOnly: true, acceptance: ["Rubric JSON shape agreed"] });
await plan(B, { op: "task.create", title: "Users API: GET /api/v1/users/:id", component: "api", scope: ["src/api/users"], requiredContracts: ["CON-001@1"] });
await plan(A, { op: "task.create", title: "Profile page", component: "web", scope: ["src/web/profile"], requiredContracts: ["CON-001@1", "CON-002@1"] });
await plan(A, { op: "task.create", title: "Grading view", component: "web", dependsOn: ["TASK-001"], requiredContracts: ["CON-001@1"] });
await plan(B, { op: "task.create", title: "Login screen copy and layout", component: "web", planningOnly: true });
await plan(A, { op: "task.claim", taskId: "TASK-001" });
await plan(A, { op: "task.submit", taskId: "TASK-001", evidence: ["docs/rubric.md written", "Reviewed with Cyrus"] });
await plan(B, { op: "task.claim", taskId: "TASK-002" });
await plan(B, { op: "task.progress", taskId: "TASK-002", status: "in_progress", note: "Route and validation done, wiring the DB query." });
await plan(B, { op: "resource.reserve", resource: "src/api/users", taskId: "TASK-002", minutes: 90 });
// Phase 5: check results as hivelink check / validate_implementation would report them.
await plan(B, { op: "check.report", component: "api", commit: "3f9c2a1d8e7b6a5c4d3e2f1a0b9c8d7e6f5a4b3c", summary: "pass: 0 error(s), 1 warning(s), 0 unverified", results: [{ contract: "CON-001@1", status: "pass", errors: 0, warnings: 1 }] });
await plan(A, { op: "check.report", component: "web", summary: "FAIL: 1 error(s), 0 warning(s), 0 unverified", results: [{ contract: "CON-001@1", status: "fail", errors: 1, warnings: 0 }] });
// Phase 6 (demo data): branch reports and integration runs as hivelink branch report / integrate would post them.
const sha = (c) => c.repeat(40).slice(0, 40);
await plan(B, { op: "branch.report", branch: "feat/users-api", commit: sha("b7e1"), taskId: "TASK-002", component: "api", pushed: true, validation: { kind: "tests", status: "pass", summary: "vitest: 18 passed" } });
await plan(A, { op: "branch.report", branch: "feat/profile-page", commit: sha("a3c9"), taskId: "TASK-003", component: "web", pushed: false });
const steps = (merge, tc, cc) => [
  { name: "resolve commits", status: "pass", ms: 120 },
  { name: "create disposable worktree", status: "pass", ms: 340 },
  { name: "typecheck base and each branch alone", status: "pass", ms: 4100 },
  { name: "merge (textual)", status: merge, ms: 210 },
  { name: "typecheck merged result", status: tc, ms: tc === "skipped" ? 0 : 1800, ...(tc === "skipped" ? { detail: "not run: the merge has textual conflicts" } : {}) },
  { name: "contract check", status: cc, ms: cc === "skipped" ? 0 : 1500 },
  { name: "cleanup", status: "pass", ms: 260 },
];
const run = (id, status, branches, findings, summary, merge = "pass", tc = "pass", cc = "pass") =>
  plan(A, { op: "integration.report", runId: id, status, base: { ref: "main", sha: sha("9d0f") }, branches, ...(merge === "pass" ? { mergedSha: sha("e5a2") } : {}), userTreeUnchanged: true, steps: steps(merge, tc, cc), findings, summary });
await run("int-demo00pass", "pass", [{ ref: "feat/users-api", sha: sha("b7e1"), taskId: "TASK-002" }, { ref: "feat/login-copy", sha: sha("c4d2") }], [], "2 branch(es) merge cleanly and pass every check");
await run("int-demo0conflict", "conflict", [{ ref: "feat/users-api", sha: sha("b7e1"), taskId: "TASK-002" }, { ref: "feat/rubric-json", sha: sha("f1a8") }], [{ kind: "textual_conflict", branch: "feat/rubric-json", files: ["src/api/assignments.ts"], message: "Git cannot merge feat/rubric-json into main + feat/users-api: conflicting edits in src/api/assignments.ts. Resolve it in a branch (rebase or merge), then integrate again." }], "textual merge conflict (1 file(s))", "fail", "skipped", "skipped");
await run("int-demo00mismatch", "fail", [{ ref: "feat/users-api", sha: sha("b7e1"), taskId: "TASK-002" }, { ref: "feat/profile-page", sha: sha("a3c9"), taskId: "TASK-003" }], [{ kind: "integration_type_error", files: ["src/web/profile.tsx"], message: "The branches merge cleanly but do not fit together: 1 type error(s) that none of them has alone. src/web/profile.tsx:14 TS2339: Property 'name' does not exist on type 'User'." }], "merges cleanly but fails: integration type error", "pass", "fail", "pass");
// Ada's person sign-in on her machine, so dashboard decisions are made as a human (the test verifier's token).
new CredentialStore(join(dir, "ada-home")).setProfile(url, { kind: "firebase", uid: "ada", displayName: "Ada", refreshToken: "preview", idToken: TestIdentityVerifier.token("ada", "Ada"), idTokenExpiresAt: Date.now() + 86_400_000, authBase: "preview", apiKey: "preview" });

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
await page.evaluate(() => (window.location.hash = "planning"));
await page.waitForSelector("text=REST API with JSON under /api/v1", { timeout: 10000 });
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "4-planning.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "tasks"));
await page.waitForSelector("text=Profile page", { timeout: 10000 });
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "5-tasks.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "contracts"));
await page.waitForSelector("text=Changes from v1", { timeout: 10000 });
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "6-contracts-breaking.png"), fullPage: true });
// A real leader click: approve CON-002 from the dashboard (goes through the human route).
await page.getByRole("button", { name: /GET \/api\/v1\/users/ }).click();
await page.getByLabel("Rationale").fill("Matches the profile page needs.");
await page.getByRole("button", { name: "Approve", exact: true }).click();
await page.waitForSelector("text=Approved by Ada", { timeout: 10000 });
await page.waitForTimeout(600);
await page.screenshot({ path: join(outDir, "7-contracts-approved.png"), fullPage: true });
const after = (await inject({ method: "GET", url: `/v1/rooms/${room.roomId}/planning`, headers: user("ada", "Ada") })).contracts[1].versions[0];
console.log("DASHBOARD_APPROVAL", JSON.stringify({ status: after.status, by: after.decision?.by }));
await page.evaluate(() => (window.location.hash = "tasks"));
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "8-tasks-after.png"), fullPage: true });
await page.evaluate(() => (window.location.hash = "integration"));
await page.waitForSelector("text=Integration runs", { timeout: 10000 });
await page.getByRole("button", { name: /merges cleanly but fails/ }).click();
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, "8b-integration.png"), fullPage: true });
await page.setViewportSize({ width: 420, height: 900 });
await page.evaluate(() => (window.location.hash = "overview"));
await page.waitForTimeout(1500);
await page.screenshot({ path: join(outDir, "9-mobile.png"), fullPage: true });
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
await page.screenshot({ path: join(outDir, "10-offline.png") });
console.log(JSON.stringify({ shots: outDir, pageErrors: errors }));
await browser.close();
await A.d.stop();
await B.d.stop();
rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
process.exit(0);
