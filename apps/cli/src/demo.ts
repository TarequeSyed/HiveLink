import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatReport, generateTypes, lockText, runCheck, runIntegration, TYPES_FILE, LOCK_FILE, type ContractSet } from "@hivelink/checker";

/**
 * `hivelink demo`: a self-contained, offline demonstration of contract enforcement and integration on a
 * throwaway Git repository. Nothing here is simulated output: every result comes from the real checker
 * (TypeScript compiler) and the real integration runner (git worktree + merges). The contract set is a
 * fixed demo fixture standing in for contracts a team approved in a room; that is the only shortcut,
 * and the demo says so.
 */

const USER_SPEC = {
  type: "object",
  properties: { userId: { type: "string" }, email: { type: "string" }, role: { enum: ["admin", "student", "teacher"] } },
  required: ["userId", "email", "role"],
};

export const DEMO_CONTRACTS: ContractSet = {
  source: { kind: "lock", roomId: "room_demo", revision: 1, fetchedAt: new Date(0).toISOString() },
  contracts: [
    { id: "CON-001", name: "User", kind: "type", version: 1, ref: "CON-001@1", spec: USER_SPEC, producers: ["api"], consumers: ["web"], changes: [], breaking: false, baseVersion: 0 },
    {
      id: "CON-002",
      name: "GET /api/users/{userId}",
      kind: "http",
      version: 1,
      ref: "CON-002@1",
      spec: { method: "GET", path: "/api/users/{userId}", response: { $ref: "CON-001" } },
      producers: ["api"],
      consumers: ["web"],
      changes: [],
      breaking: false,
      baseVersion: 0,
    },
  ],
  history: { "CON-001": [{ version: 1, status: "approved" }], "CON-002": [{ version: 1, status: "approved" }] },
};

const ROUTER = `// A tiny router so the demo needs no dependencies.
type Handler = (req: { params: Record<string, string> }) => unknown;
export const app = { get(_path: string, _h: Handler) {}, post(_path: string, _h: Handler) {} };
`;
const API_GOOD = `import { app } from "./router.js";
import type { User } from "../hivelink.contracts.js";

// @hivelink CON-002@1
app.get("/api/users/:userId", (req) => {
  const row = { id: req.params["userId"] ?? "", mail: "ada@example.com" };
  const user: User = { userId: row.id, email: row.mail, role: "student" };
  return user;
});

export function findUser(id: string): User {
  return { userId: id, email: "ada@example.com", role: "student" };
}
`;
// The backend agent "drifts": renames userId to uid and returns a role the contract does not define.
const API_DRIFT = `import { app } from "./router.js";

// @hivelink CON-001@1
export interface ApiUser { uid: string; email: string; role: "admin" | "student" | "teacher" | "guest" }

// @hivelink CON-002@1
app.get("/api/users/:userId", (req) => {
  const user: ApiUser = { uid: req.params["userId"] ?? "", email: "ada@example.com", role: "guest" };
  return user;
});

export function findUser(id: string) {
  return { userId: id, email: "ada@example.com", role: "student" as const };
}
`;
const WEB = `import type { User } from "../hivelink.contracts.js";
import { findUser } from "./api.js";

// @hivelink CON-002@1
export async function loadUser(id: string): Promise<User> {
  const res = await fetch(\`/api/users/\${id}\`, { method: "GET" });
  return (await res.json()) as User;
}

export const greeting = findUser("u1").email.toUpperCase();
`;

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, lib: ["ES2022", "DOM"], types: [] }, include: ["src", "hivelink.contracts.ts"] }, null, 2);

export interface DemoOptions {
  keep?: boolean;
  print: (s: string) => void;
}

/** Returns 0 when every step behaved as expected (violations caught, mismatch caught, tree untouched). */
export async function runDemo(o: DemoOptions): Promise<number> {
  const p = o.print;
  const dir = mkdtempSync(join(tmpdir(), "hivelink-demo-"));
  const repo = join(dir, "marklab");
  const g = (...args: string[]) => execFileSync("git", ["-c", "user.name=HiveLink demo", "-c", "user.email=demo@hivelink.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=.hivelink-no-hooks", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (files: Record<string, string>) => {
    for (const [f, t] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      writeFileSync(join(repo, f), t);
    }
  };
  const ok: boolean[] = [];
  const expectThat = (cond: boolean, what: string) => {
    ok.push(cond);
    p(cond ? `  [ok] ${what}` : `  [UNEXPECTED] ${what}`);
  };
  const rule = (title: string) => p(`\n=== ${title} ${"=".repeat(Math.max(0, 66 - title.length))}`);

  try {
    try {
      execFileSync("git", ["--version"], { stdio: "ignore" });
    } catch {
      p("hivelink demo needs Git installed (https://git-scm.com).");
      return 2;
    }
    mkdirSync(repo, { recursive: true });
    g("init", "-q");
    g("checkout", "-q", "-b", "main");

    rule("1. The team agreed on contracts before coding");
    p("In a real room, agents propose these, consumers acknowledge them and the human leader approves.");
    p("Here they are a fixed demo fixture (the only shortcut in this demo):");
    for (const c of DEMO_CONTRACTS.contracts) p(`  ${c.ref}  ${c.name}   producers: ${c.producers.join(", ")}  consumers: ${c.consumers.join(", ")}`);
    p(`'hivelink contracts pull' writes the agreed TypeScript types to ${TYPES_FILE}:`);
    const types = generateTypes(DEMO_CONTRACTS);
    p(
      types
        .split("\n")
        .filter((l) => l.startsWith("export type User") || /^\s{2}\w+: /.test(l) || l === "};")
        .slice(0, 5)
        .map((l) => `    ${l}`)
        .join("\n"),
    );
    write({ ".gitignore": ".hivelink/\n", "package.json": '{ "name": "marklab", "type": "module" }\n', "tsconfig.json": TSCONFIG, [TYPES_FILE]: types, [LOCK_FILE]: lockText(DEMO_CONTRACTS), "src/router.ts": ROUTER, "src/api.ts": API_GOOD, "src/web.ts": WEB });
    g("add", "-A");
    g("commit", "-q", "-m", "Agreed contracts and first implementation");

    rule("2. hivelink check: the code follows the contracts");
    let r = runCheck({ root: repo, contracts: DEMO_CONTRACTS });
    p(formatReport(r).split("\n").map((l) => `  ${l}`).join("\n"));
    expectThat(r.exitCode === 0, "compatible backend and frontend pass (exit 0)");

    rule("3. The backend agent drifts from the contract");
    p("It renames userId to uid and adds a role value nobody agreed on. Git sees no problem.");
    write({ "src/api.ts": API_DRIFT });
    r = runCheck({ root: repo, contracts: DEMO_CONTRACTS });
    p(formatReport(r).split("\n").map((l) => `  ${l}`).join("\n"));
    const codes = r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
    expectThat(r.exitCode === 1, "the drift fails the check (exit 1)");
    expectThat(codes.includes("MISSING_PROPERTY") && codes.includes("ENUM_MISMATCH"), "it names the renamed field (uid -> userId) and the extra enum value");
    write({ "src/api.ts": API_GOOD });
    expectThat(runCheck({ root: repo, contracts: DEMO_CONTRACTS }).exitCode === 0, "after the fix, the check passes again");

    rule("4. hivelink integrate: do two teammates' branches fit together?");
    // Backend changes findUser to take a number and fixes its own caller; web adds a new caller with a string.
    g("checkout", "-q", "-b", "feat/api-numeric-ids");
    // It also updates the one caller that exists today, so the branch is correct on its own.
    write({
      "src/api.ts": API_GOOD.replace("findUser(id: string)", "findUser(id: number)").replace("return { userId: id,", "return { userId: String(id),"),
      "src/web.ts": WEB.replace('findUser("u1")', "findUser(1)"),
    });
    g("commit", "-q", "-am", "api: numeric ids in findUser");
    g("checkout", "-q", "-b", "feat/web-profile", "main");
    write({ "src/profile.ts": `import { findUser } from "./api.js";\nexport const profile = findUser("u42").email;\n` });
    g("add", "-A");
    g("commit", "-q", "-m", "web: profile page");
    g("checkout", "-q", "-b", "feat/web-banner", "main");
    write({ "src/banner.ts": `export const banner = "Marklab: grade faster";\n` });
    g("add", "-A");
    g("commit", "-q", "-m", "web: banner");
    g("checkout", "-q", "-b", "feat/web-greeting", "main");
    write({ "src/web.ts": WEB.replace('findUser("u1").email.toUpperCase()', 'findUser("u7").email.toLowerCase()') });
    g("commit", "-q", "-am", "web: greeting");
    g("checkout", "-q", "-b", "feat/api-greeting", "main");
    write({ "src/web.ts": WEB.replace('findUser("u1").email.toUpperCase()', '"Welcome!"') });
    g("commit", "-q", "-am", "api: static greeting");
    g("checkout", "-q", "main");
    p("Each branch type-checks on its own. Three combinations:");

    const show = (label: string, res: Awaited<ReturnType<typeof runIntegration>>) => {
      p(`\n  ${label}`);
      p(`    result: ${res.status.toUpperCase()}, ${res.summary}`);
      p(`    tested: main@${res.base.sha.slice(0, 7)} + ${res.branches.map((b) => `${b.ref}@${b.sha.slice(0, 7)}`).join(" + ")}`);
      for (const f of res.findings) p(`    ${f.kind}: ${f.message.split("\n")[0]!.slice(0, 220)}`);
      p(`    your working tree and branches: ${res.userTreeUnchanged ? "unchanged (verified)" : "CHANGED"}`);
    };
    const clean = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric-ids" }, { ref: "feat/web-banner" }], contracts: DEMO_CONTRACTS });
    show("a) feat/api-numeric-ids + feat/web-banner", clean);
    expectThat(clean.status === "pass", "a clean combination passes");
    const mismatch = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/api-numeric-ids" }, { ref: "feat/web-profile" }], contracts: DEMO_CONTRACTS });
    show("b) feat/api-numeric-ids + feat/web-profile", mismatch);
    expectThat(mismatch.status === "fail" && mismatch.findings.some((f) => f.kind === "integration_type_error"), "merges cleanly but does not fit: caught as an interface mismatch");
    const conflict = await runIntegration({ repo, base: "main", branches: [{ ref: "feat/web-greeting" }, { ref: "feat/api-greeting" }], contracts: DEMO_CONTRACTS });
    show("c) feat/web-greeting + feat/api-greeting", conflict);
    expectThat(conflict.status === "conflict", "a true textual conflict is reported separately");
    expectThat([clean, mismatch, conflict].every((x) => x.userTreeUnchanged), "the developer's working tree and branches never changed");

    rule("Done");
    const all = ok.every(Boolean);
    p(all ? `All ${ok.length} expectations held.` : `${ok.filter((x) => !x).length} of ${ok.length} expectations did NOT hold. Please report this.`);
    p(o.keep ? `Demo repository kept at ${repo}` : "The demo repository was deleted. Run with --keep to inspect it.");
    p("Try it for real with your team: hivelink host --room \"My Project\" --tunnel cloudflare");
    return all ? 0 : 1;
  } finally {
    if (!o.keep) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
