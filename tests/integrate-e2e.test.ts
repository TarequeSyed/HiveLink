/**
 * Phase 6 end to end: branch reports, task-based integration through the real CLI, results shared
 * with the room, agent validation reports through the daemon, and the CI workflow template.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialStore, Daemon, daemonClientFor } from "@hivelink/local-daemon";
import { bearer, harness, twoPersonRoom, waitFor, type Harness } from "./helpers.js";

const CLI = resolve(import.meta.dirname, "../apps/cli/dist/bin.js");
let h: Harness;
let dir: string;
let home: string;
let repo: string;
let ids: Awaited<ReturnType<typeof twoPersonRoom>>;

const g = (...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (files: Record<string, string>) => {
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), t);
  }
};
/** Async: the server runs in this process. */
const cli = (args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd: repo, env: { ...process.env, HIVELINK_HOME: home } });
    let out = "";
    let err = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString()));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("close", (code) => done({ code, out, err }));
  });
const plan = async () =>
  (await h.app.inject({ method: "GET", url: "/v1/planning", headers: bearer(ids.ada.token) })).json<{
    branches: { branch: string; commit: string; taskId?: string; pushed: boolean; validations: { kind: string; status: string; summary: string }[] }[];
    integrations: { runId: string; status: string; branches: { ref: string; sha: string; taskId?: string }[]; findings: { kind: string }[]; userTreeUnchanged: boolean }[];
  }>();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-int-e2e-"));
  home = join(dir, "home");
  repo = join(dir, "repo");
  mkdirSync(repo);
  h = await harness({}, true);
  ids = await twoPersonRoom(h);
  new CredentialStore(home).setSession({ serverUrl: h.url!, roomId: ids.roomId, roomName: "Marklab", sessionId: ids.bo.sessionId, token: ids.bo.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
  for (const title of ["Users API", "Profile page"]) {
    const r = await h.app.inject({ method: "POST", url: "/v1/planning/ops", headers: bearer(ids.bo.token), payload: { requestId: `req-task-${title.replace(/\W/g, "")}`, op: { op: "task.create", title, planningOnly: true } } });
    expect(r.statusCode).toBe(201);
  }
  g("init", "-q");
  g("checkout", "-q", "-b", "main");
  write({
    ".gitignore": ".hivelink/\n",
    "hivelink.config.json": JSON.stringify({ format_version: 1, serverUrl: h.url, roomId: ids.roomId, project: "Marklab" }),
    "package.json": '{ "type": "module" }\n',
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, types: [] }, include: ["src"] }),
    "src/users.ts": `export function getUser(id: string) { return { userId: id }; }\n`,
  });
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  g("checkout", "-q", "-b", "feat/api");
  write({ "src/users.ts": `export function getUser(id: number) { return { userId: id }; }\n` });
  g("commit", "-q", "-am", "numeric ids");
  g("checkout", "-q", "-b", "feat/web", "main");
  write({ "src/profile.ts": `import { getUser } from "./users.js";\nexport const p = getUser("u1").userId.toUpperCase();\n` });
  g("add", "-A");
  g("commit", "-q", "-m", "profile");
  g("checkout", "-q", "main");
}, 60_000);

afterAll(async () => {
  await h.app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("branch tracking and integration through the CLI", () => {
  it("branch report records the branch, exact commit, task and push state", async () => {
    g("checkout", "-q", "feat/api");
    const r = await cli(["branch", "report", "--task", "TASK-001", "--component", "api"]);
    g("checkout", "-q", "main");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/not pushed yet/);
    expect((await plan()).branches).toEqual([expect.objectContaining({ branch: "feat/api", commit: g("rev-parse", "feat/api"), taskId: "TASK-001", pushed: false })]);
  });

  it("integrates a task's reported commit with a branch, finds the interface mismatch, and shares the exact SHAs", async () => {
    const r = await cli(["integrate", "--base", "main", "--task", "TASK-001", "feat/web"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/INTERFACE MISMATCH \(only when combined\)/);
    expect(r.out).toMatch(/Your working tree and branches: unchanged \(verified\)/);
    expect(r.out).toMatch(/Result shared with the room/);
    const runs = (await plan()).integrations;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "fail", userTreeUnchanged: true, findings: [{ kind: "integration_type_error" }] });
    expect(runs[0]!.branches).toEqual([{ ref: "feat/web", sha: g("rev-parse", "feat/web") }, { ref: "feat/api", sha: g("rev-parse", "feat/api"), taskId: "TASK-001" }]);
  }, 120_000);

  it("refuses --run without consent, and explains why", async () => {
    const r = await cli(["integrate", "feat/web", "--run", "npm test"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--allow-run/);
  });

  it("an unknown task or branch is reported clearly (exit 2 for unavailable commits)", async () => {
    expect((await cli(["integrate", "--task", "TASK-002"])).err).toMatch(/No branch has been reported for TASK-002/);
    const missing = await cli(["integrate", "feat/nowhere", "--no-report"]);
    expect(missing.code).toBe(2);
    expect(missing.out).toMatch(/NOT AVAILABLE \[feat\/nowhere\]/);
  });

  it("ci init writes a read-only workflow without secrets", async () => {
    const r = await cli(["ci", "init"]);
    expect(r.code).toBe(0);
    const yml = readFileSync(join(repo, ".github", "workflows", "hivelink.yml"), "utf8");
    expect(yml).toMatch(/permissions:\n {2}contents: read/);
    expect(yml).toContain("hivelink check --offline --strict --no-report");
    expect(yml).not.toMatch(/secrets\./);
    expect((await cli(["ci", "init"])).err).toMatch(/already exists/);
  });
});

describe("agents: report_validation_result through the daemon", () => {
  it("reports the workspace's branch with a validation result they ran", async () => {
    const d = new Daemon({ home, port: 0 });
    const info = await d.start();
    try {
      await waitFor(() => d.status()[0]?.state === "online");
      g("checkout", "-q", "feat/web");
      const r = await daemonClientFor(info, repo).localBranchReport({ taskId: "TASK-002", validation: { kind: "tests", status: "pass", summary: "vitest: 12 passed" } });
      g("checkout", "-q", "main");
      expect(r).toMatchObject({ branch: "feat/web", pushed: false, reported: true });
      const b = (await plan()).branches.find((x) => x.branch === "feat/web");
      expect(b).toMatchObject({ taskId: "TASK-002", validations: [expect.objectContaining({ kind: "tests", status: "pass", summary: "vitest: 12 passed" })] });
    } finally {
      await d.stop();
    }
  }, 60_000);
});
