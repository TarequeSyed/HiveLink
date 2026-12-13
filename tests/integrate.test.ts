/**
 * Phase 6 gate: disposable integration of selected commits in a real Git repository.
 * Clean combination passes; textually mergeable but incompatible combination fails; a true textual
 * conflict is reported separately; tested SHAs are recorded; the developer's tree and branches are unchanged.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runIntegration, type ContractSet } from "@hivelink/checker";

let repo: string;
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
const branch = (name: string, files: Record<string, string>) => {
  g("checkout", "-q", "-b", name, "main");
  write(files);
  g("add", "-A");
  g("commit", "-q", "-m", name);
  g("checkout", "-q", "main");
};

const USERS = `// @hivelink CON-001@1
export interface User { userId: string; name: string }
export function getUser(id: string): User { return { userId: id, name: "Ada" }; }
`;
const userSpec = { type: "object", properties: { userId: { type: "string" }, name: { type: "string" } }, required: ["userId", "name"] };
const CONTRACTS: ContractSet = {
  source: { kind: "live", roomId: "room_t", revision: 1, fetchedAt: "2030-01-01T00:00:00Z" },
  contracts: [{ id: "CON-001", name: "User", kind: "type", version: 1, ref: "CON-001@1", spec: userSpec, producers: ["api"], consumers: ["web"], changes: [], breaking: false, baseVersion: 0 }],
  history: { "CON-001": [{ version: 1, status: "approved" }] },
};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "hivelink-int-"));
  g("init", "-q");
  g("checkout", "-q", "-b", "main");
  write({
    ".gitignore": ".hivelink/\n",
    "package.json": '{ "type": "module" }\n',
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, types: [] }, include: ["src"] }),
    "src/shared/users.ts": USERS,
    "src/app.ts": `import { getUser } from "./shared/users.js";\nexport const first = getUser("u1").name;\n`,
  });
  g("add", "-A");
  g("commit", "-q", "-m", "base");
  // Backend changes the interface (and fixes its own callers). Compiles alone.
  branch("feat/api-numeric", {
    "src/shared/users.ts": USERS.replace("userId: string", "userId: number").replace("getUser(id: string): User { return { userId: id", "getUser(id: number): User { return { userId: id"),
    "src/app.ts": `import { getUser } from "./shared/users.js";\nexport const first = getUser(1).name;\n`,
  });
  // Frontend adds a new file against the old interface. Compiles alone; different files from the backend.
  branch("feat/web-profile", { "src/web/profile.ts": `import { getUser } from "../shared/users.js";\nexport const label = getUser("u2").userId.toUpperCase();\n` });
  // Compatible with everything.
  branch("feat/web-ok", { "src/web/ok.ts": `import { first } from "../app.js";\nexport const shout = first.toUpperCase();\n` });
  // Edits the same line as feat/api-numeric: a true textual conflict.
  branch("feat/conflict", { "src/shared/users.ts": USERS.replace('name: "Ada"', 'name: "Bo"').replace("getUser(id: string): User", "getUser(id: string, _fresh = false): User") });
  // Broken on its own.
  branch("feat/broken", { "src/broken.ts": `export const x: number = "nope";\n` });
  // An uncommitted edit in the developer's tree that must survive.
  writeFileSync(join(repo, "src", "app.ts"), readFileSync(join(repo, "src", "app.ts"), "utf8") + "// work in progress\n");
}, 60_000);

afterAll(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const sha = (ref: string) => g("rev-parse", ref);
const untouched = () => ({ head: g("rev-parse", "--abbrev-ref", "HEAD"), refs: g("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"), status: g("status", "--porcelain"), worktrees: g("worktree", "list").split("\n").length, wip: readFileSync(join(repo, "src", "app.ts"), "utf8") });

describe("hivelink integrate", () => {
  it("a clean combination passes; exact SHAs are recorded; the developer's tree, branches and uncommitted work are unchanged", async () => {
    const before = untouched();
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric" }, { ref: "feat/web-ok", taskId: "TASK-002" }] });
    expect(r.status).toBe("pass");
    expect(r.findings).toEqual([]);
    expect(r.base).toEqual({ ref: "main", sha: sha("main") });
    expect(r.branches).toEqual([{ ref: "feat/api-numeric", sha: sha("feat/api-numeric") }, { ref: "feat/web-ok", sha: sha("feat/web-ok"), taskId: "TASK-002" }]);
    expect(r.mergedSha).toMatch(/^[0-9a-f]{40}$/);
    expect(r.steps.map((s) => [s.name, s.status])).toEqual([
      ["resolve commits", "pass"],
      ["create disposable worktree", "pass"],
      ["typecheck base and each branch alone", "pass"],
      ["merge (textual)", "pass"],
      ["typecheck merged result", "pass"],
      ["contract check", "skipped"],
      ["cleanup", "pass"],
    ]);
    expect(r.userTreeUnchanged).toBe(true);
    expect(untouched()).toEqual(before);
    expect(existsSync(r.workspace)).toBe(false);
    expect(JSON.parse(readFileSync(r.reportFile, "utf8")).runId).toBe(r.runId);
    // The merged commit is not on any branch.
    expect(g("branch", "--contains", r.mergedSha!)).toBe("");
  }, 120_000);

  it("textually mergeable but incompatible: fails as an integration type error that neither branch has alone", async () => {
    const before = untouched();
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric" }, { ref: "feat/web-profile" }] });
    expect(r.status).toBe("fail");
    expect(r.steps.find((s) => s.name === "merge (textual)")?.status).toBe("pass");
    expect(r.findings.map((f) => f.kind)).toEqual(["integration_type_error"]);
    expect(r.findings[0]!.files).toEqual(["src/web/profile.ts"]);
    expect(r.findings[0]!.message).toMatch(/src\/web\/profile\.ts:2 TS2345/);
    expect(untouched()).toEqual(before);
  }, 120_000);

  it("a true textual conflict is reported separately, and no type check is claimed", async () => {
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric" }, { ref: "feat/conflict" }] });
    expect(r.status).toBe("conflict");
    expect(r.findings).toEqual([expect.objectContaining({ kind: "textual_conflict", branch: "feat/conflict", files: ["src/shared/users.ts"] })]);
    expect(r.steps.find((s) => s.name === "typecheck merged result")).toMatchObject({ status: "skipped" });
    expect(r.mergedSha).toBeUndefined();
    expect(r.userTreeUnchanged).toBe(true);
  }, 120_000);

  it("a branch that is broken on its own is blamed on that branch, not on the combination", async () => {
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/broken" }, { ref: "feat/web-ok" }] });
    expect(r.status).toBe("fail");
    expect(r.findings).toEqual([expect.objectContaining({ kind: "branch_type_error", branch: "feat/broken", files: ["src/broken.ts"] })]);
  }, 120_000);

  it("the merged code is checked against the approved contracts", async () => {
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric" }, { ref: "feat/web-ok" }], contracts: CONTRACTS });
    expect(r.status).toBe("fail");
    const f = r.findings.find((x) => x.kind === "contract_violation")!;
    expect(f.files).toEqual(["src/shared/users.ts"]);
    expect(f.message).toMatch(/TYPE_MISMATCH CON-001@1/);
  }, 120_000);

  it("unreachable branches and unpushed commits are reported, nothing is fetched, and no worktree is created", async () => {
    const r = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/missing" }, { ref: "feat/remote", sha: "deadbeef".repeat(5) }] });
    expect(r.status).toBe("error");
    expect(r.findings.map((f) => f.kind)).toEqual(["unreachable_ref", "unreachable_ref"]);
    expect(r.findings[1]!.message).toMatch(/must push it/);
    expect(r.steps.map((s) => s.name)).toEqual(["resolve commits"]);
  });

  it("build/test commands need consent, run with a minimal environment and a time limit, and their failures are recorded", async () => {
    await expect(runIntegration({ repo, base: "main", branches: [{ ref: "feat/web-ok" }], commands: ["node -v"] })).rejects.toThrow(/allowRun/);
    process.env["HIVELINK_TEST_SECRET"] = "s3cr3t-value";
    try {
      const r = await runIntegration({
        repo,
        base: "main",
        branches: [{ ref: "feat/web-ok" }],
        allowRun: true,
        commandTimeoutMs: 4000,
        commands: [`node -e "process.exit(process.env.HIVELINK_TEST_SECRET ? 3 : 0)"`, `node -e "console.log('boom'); process.exit(2)"`, `node -e "setTimeout(() => {}, 60000)"`],
      });
      expect(r.steps.filter((s) => s.name.startsWith("run:")).map((s) => [s.status, s.detail])).toEqual([
        ["pass", "exit 0"],
        ["fail", "exit 2"],
        ["fail", "timed out"],
      ]);
      expect(r.findings.map((f) => f.kind)).toEqual(["command_failed", "command_failed"]);
      expect(r.findings[0]!.message).toMatch(/exited with 2[\s\S]*boom/);
      expect(r.findings[1]!.message).toMatch(/timed out after 4 s/);
      expect(r.status).toBe("fail");
      expect(r.userTreeUnchanged).toBe(true);
      expect(existsSync(r.workspace)).toBe(false);
    } finally {
      delete process.env["HIVELINK_TEST_SECRET"];
    }
  }, 120_000);
});
