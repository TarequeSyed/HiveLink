/**
 * Phase 5 end to end: the real CLI (subprocess) against a real server, in a real Git repository.
 * Contracts are negotiated through the API (agent proposes, human leader approves), then checked.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialStore, Daemon, daemonClientFor, writeProjectConfig } from "@hivelink/local-daemon";
import { bearer, harness, twoPersonRoom, user, waitFor, type Harness } from "./helpers.js";

const CLI = resolve(import.meta.dirname, "../apps/cli/dist/bin.js");
let h: Harness;
let dir: string;
let home: string;
let repo: string;
let ids: Awaited<ReturnType<typeof twoPersonRoom>>;
let n = 0;

const userSpec = { type: "object", properties: { userId: { type: "string" }, email: { type: "string" }, role: { enum: ["admin", "student", "teacher"] } }, required: ["userId", "email", "role"] };
const GOOD = `// @hivelink CON-001@1
export interface User { userId: string; email: string; role: "admin" | "student" | "teacher" }
`;
const BAD = `// @hivelink CON-001@1
export interface User { uid: string; email: string; role: "admin" | "student" | "teacher" }
`;

async function agentOp(op: Record<string, unknown>) {
  const r = await h.app.inject({ method: "POST", url: "/v1/planning/ops", headers: bearer(ids.bo.token), payload: { requestId: `req-e2e-${++n}`, op } });
  if (r.statusCode >= 300) throw new Error(`${r.statusCode} ${r.body}`);
  return r.json<{ result: Record<string, unknown> }>();
}
async function leaderOp(op: Record<string, unknown>) {
  const r = await h.app.inject({ method: "POST", url: `/v1/rooms/${ids.roomId}/planning/ops`, headers: user("ada", "ADA"), payload: { requestId: `req-e2e-${++n}`, op } });
  if (r.statusCode >= 300) throw new Error(`${r.statusCode} ${r.body}`);
}
/** Async on purpose: the server runs in this process, so a blocking spawn would starve it. */
function exec(cmd: string, args: string[], cwd: string, env: Record<string, string | undefined>) {
  return new Promise<{ code: number | null; out: string; err: string; status: number | null; stdout: string; stderr: string }>((done) => {
    const p = spawn(cmd, args, { cwd, env });
    let out = "";
    let err = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString()));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("close", (code) => done({ code, out, err, status: code, stdout: out, stderr: err }));
  });
}
const cli = (args: string[], cwd = repo, hivelinkHome = home) => exec(process.execPath, [CLI, ...args], cwd, { ...process.env, HIVELINK_HOME: hivelinkHome });
const git = (args: string[], cwd = repo) => exec("git", ["-c", "user.email=t@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], cwd, { ...process.env, HIVELINK_HOME: home });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-e2e5-"));
  home = join(dir, "home");
  repo = join(dir, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  h = await harness({}, true);
  ids = await twoPersonRoom(h);
  writeProjectConfig(repo, { format_version: 1, serverUrl: h.url!, roomId: ids.roomId, project: "Marklab" });
  new CredentialStore(home).setSession({ serverUrl: h.url!, roomId: ids.roomId, roomName: "Marklab", sessionId: ids.bo.sessionId, token: ids.bo.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
  // Negotiated before any code: the agent proposes, the consumer acknowledges, the human leader approves.
  await agentOp({ op: "contract.propose", name: "User", kind: "type", summary: "User record", spec: userSpec, producers: ["api"], consumers: ["web"] });
  await agentOp({ op: "contract.ack", contractId: "CON-001", version: 1, component: "web" });
  await leaderOp({ op: "contract.decide", contractId: "CON-001", version: 1, outcome: "approved", rationale: "agreed" });
  expect((await git(["init", "-q"])).status).toBe(0);
}, 60_000);

afterAll(async () => {
  await h.app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("hivelink check through the CLI", () => {
  it("contracts pull writes the lock and the agreed TypeScript types", async () => {
    const r = (await cli(["contracts", "pull"]));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Approved: CON-001@1/);
    expect(JSON.parse(readFileSync(join(repo, "hivelink.contracts.json"), "utf8")).contracts[0].ref).toBe("CON-001@1");
    expect(readFileSync(join(repo, "hivelink.contracts.ts"), "utf8")).toContain("export type User = {\n  userId: string;");
  });

  it("compatible code passes (exit 0) and the result is shared with the room", async () => {
    writeFileSync(join(repo, "src", "user.ts"), GOOD);
    const r = (await cli(["check", "--component", "api"]));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/PASS: 0 error/);
    const plan = (await h.app.inject({ method: "GET", url: "/v1/planning", headers: bearer(ids.ada.token) })).json<{ checks: { by: { memberId: string }; component?: string; results: { contract: string; status: string }[] }[] }>();
    expect(plan.checks).toEqual([expect.objectContaining({ by: expect.objectContaining({ memberId: "bo" }), component: "api", results: [{ contract: "CON-001@1", status: "pass", errors: 0, warnings: 0 }] })]);
  });

  it("incompatible code fails (exit 1) with file, line, expected and found in the JSON report", async () => {
    writeFileSync(join(repo, "src", "user.ts"), BAD);
    const r = (await cli(["check", "--json", "--no-report"]));
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out) as { diagnostics: Record<string, unknown>[] };
    expect(report.diagnostics[0]).toMatchObject({ severity: "error", code: "MISSING_PROPERTY", contract: "CON-001@1", file: "src/user.ts", line: 2, path: "$.userId", observed: "uid (not in the contract)" });
  });

  it("could not check at all is exit 2, never a silent pass", async () => {
    const outside = mkdtempSync(join(dir, "outside-"));
    const r = (await cli(["check"], outside));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/cannot check/);
    expect((await cli(["check", "--offline"], outside)).code).toBe(2);
  });

  it("the git hook blocks a bad commit; --no-verify bypasses it, but the CI check still fails", async () => {
    writeFileSync(join(repo, "src", "user.ts"), BAD);
    expect((await cli(["hooks", "install"])).code).toBe(0);
    (await git(["add", "-A"]));
    const blocked = (await git(["commit", "-q", "-m", "bad"]));
    expect(blocked.status).not.toBe(0);
    expect(blocked.stdout + blocked.stderr).toMatch(/MISSING_PROPERTY[\s\S]*Commit blocked by HiveLink/);
    expect((await git(["log", "--oneline"])).stdout.trim()).toBe("");
    // Bypass: the hook is advisory, so the commit goes through...
    expect((await git(["commit", "-q", "--no-verify", "-m", "bad (bypassed)"])).status).toBe(0);
    // ...but the deterministic CI check on the committed lock still fails.
    expect((await cli(["check", "--offline", "--strict", "--no-report"])).code).toBe(1);
    // Fixing the code lets a normal commit through the hook.
    writeFileSync(join(repo, "src", "user.ts"), GOOD);
    (await git(["add", "-A"]));
    expect((await git(["commit", "-q", "-m", "fix"])).status).toBe(0);
    expect((await cli(["hooks", "remove"])).out).toMatch(/Removed/);
  });

  it("refuses to replace someone else's pre-commit hook without --force", async () => {
    const hookPath = join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(hookPath, "#!/bin/sh\necho mine\n");
    expect((await cli(["hooks", "install"])).err).toMatch(/not written by HiveLink/);
    expect((await cli(["hooks", "install", "--force"])).code).toBe(0);
    expect(existsSync(`${hookPath}.hivelink-backup`)).toBe(true);
    expect((await cli(["hooks", "remove"])).out).toMatch(/restored the previous one/);
    expect(readFileSync(hookPath, "utf8")).toContain("echo mine");
  });

  it("after a breaking amendment is approved, code bound to the old version and the old lock are reported", async () => {
    await agentOp({ op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "id becomes number", spec: { ...userSpec, properties: { ...userSpec.properties, userId: { type: "number" } } } });
    await agentOp({ op: "contract.ack", contractId: "CON-001", version: 2, component: "web" });
    await leaderOp({ op: "contract.decide", contractId: "CON-001", version: 2, outcome: "approved", rationale: "numeric ids" });
    writeFileSync(join(repo, "src", "user.ts"), GOOD);
    const r = JSON.parse((await cli(["check", "--json", "--no-report"])).out) as { exitCode: number; diagnostics: { code: string; expected?: string }[] };
    expect(r.exitCode).toBe(1);
    expect(r.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(["STALE_CONTRACT", "LOCK_STALE", "TYPES_OUTDATED"]));
    expect(r.diagnostics.find((d) => d.code === "STALE_CONTRACT")?.expected).toBe("CON-001@2");
  });

  it("when the room is unreachable, the committed lock is used and marked stale", async () => {
    // A HIVELINK_HOME with no session for the room: the room cannot be asked, so the lock is used.
    const unreachable = await cli(["check", "--json", "--no-report"], repo, join(dir, "nobody-home"));
    const report = JSON.parse(unreachable.stdout) as { source: { kind: string }; diagnostics: { code: string }[] };
    expect(report.source.kind).toBe("lock");
    expect(report.diagnostics.map((d) => d.code)).toContain("SNAPSHOT_STALE");
  });
});

describe("agents: validate_implementation through the daemon, and targeted change notices", () => {
  it("runs the check in the workspace, posts it, and tells the workspace when a contract it builds on changes", async () => {
    const d = new Daemon({ home, port: 0 });
    const info = await d.start();
    try {
      await waitFor(() => d.status()[0]?.state === "online");
      const client = daemonClientFor(info, repo);
      // The workspace's lock still says CON-001@1 (pulled before the amendment).
      const first = await client.localCheck({ component: "web" });
      expect(first["exitCode"]).toBe(1);
      expect(first["reported"]).toBe(true);
      // Start following this conversation, then the leader approves another version.
      const updates = (conv: string) => fetch(`http://127.0.0.1:${info.port}/local/updates?workspace=${encodeURIComponent(repo)}&conversation=${conv}`, { headers: { authorization: `Bearer ${info.token}` } }).then((r) => r.json() as Promise<{ planning: { summary: string; action?: string }[] }>);
      await updates("conv-1");
      // Non-breaking: v2 plus an optional name.
      await agentOp({ op: "contract.amend", contractId: "CON-001", baseVersion: 2, summary: "add name", spec: { ...userSpec, properties: { ...userSpec.properties, userId: { type: "number" }, name: { type: "string" } } } });
      await agentOp({ op: "contract.ack", contractId: "CON-001", version: 3, component: "web" });
      await leaderOp({ op: "contract.decide", contractId: "CON-001", version: 3, outcome: "approved", rationale: "ok" });
      await waitFor(async () => (d.status()[0]?.revision ?? 0) >= (await h.app.inject({ method: "GET", url: "/v1/room/status", headers: bearer(ids.ada.token) })).json<{ revision: number }>().revision);
      const u = await updates("conv-1");
      const notice = u.planning.find((p) => p.action);
      expect(notice?.action).toMatch(/CON-001 is now v3; this workspace builds on CON-001@1/);
    } finally {
      await d.stop();
    }
  }, 60_000);
});
