/**
 * Phase 5 gate: contract enforcement on real TypeScript code (TypeScript compiler API, not regex).
 * Each test writes a small project into a temp folder and checks it against approved contracts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertMatchesContract, EXIT, generateTypes, lockText, readLock, runCheck, TYPES_FILE, validateValue, type ContractSet } from "@hivelink/checker";

const userV2 = { type: "object", properties: { userId: { type: "string" }, email: { type: "string" }, role: { enum: ["admin", "student", "teacher"] } }, required: ["userId", "email", "role"] };
const SET: ContractSet = {
  source: { kind: "live", roomId: "room_test", revision: 42, fetchedAt: "2030-01-01T00:00:00.000Z" },
  contracts: [
    { id: "CON-001", name: "User", kind: "type", version: 2, ref: "CON-001@2", spec: userV2, producers: ["api"], consumers: ["web"], changes: [{ path: "$.userId", change: "field added (renamed from id)", breaking: true }], breaking: true, baseVersion: 1 },
    { id: "CON-002", name: "GET /api/users/{userId}", kind: "http", version: 1, ref: "CON-002@1", spec: { method: "GET", path: "/api/users/{userId}", response: { $ref: "CON-001" } }, producers: ["api"], consumers: ["web"], changes: [], breaking: false, baseVersion: 0 },
  ],
  history: { "CON-001": [{ version: 1, status: "superseded" }, { version: 2, status: "approved" }], "CON-002": [{ version: 1, status: "approved" }], "CON-003": [{ version: 1, status: "review" }] },
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>, withTypes = false) {
  const root = mkdtempSync(join(tmpdir(), "hivelink-check-"));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  if (withTypes) writeFileSync(join(root, TYPES_FILE), generateTypes(SET));
  return root;
}
const check = (root: string, extra: Partial<Parameters<typeof runCheck>[0]> = {}) => runCheck({ root, contracts: SET, ...extra });
const codes = (r: ReturnType<typeof runCheck>, sev = "error") => r.diagnostics.filter((d) => d.severity === sev).map((d) => d.code);

const APP = `const app = { get(_p: string, h: (req: unknown) => unknown) { return h; }, post(_p: string, h: (req: unknown) => unknown) { return h; } };\n`;
const BACKEND = (body: string) =>
  `${APP}
// @hivelink CON-001@2
export interface User { userId: string; email: string; role: "admin" | "student" | "teacher" }
${body}`;
const FRONTEND = `const API = "https://api.example";
export async function loadUser(id: string) {
  // @hivelink CON-002@1
  const res = await fetch(\`\${API}/api/users/\${id}\`, { method: "GET" });
  return res.json();
}
`;

describe("hivelink check: compatible code", () => {
  it("passes a backend type, route and handler and a frontend fetch that follow the contracts", () => {
    const root = project({
      "api/users.ts": BACKEND(`
// @hivelink CON-002@1
app.get("/api/users/:userId", async (_req) => {
  const row = { id: "u1", mail: "ada@example.com" };
  const result: User = { userId: row.id, email: row.mail, role: "student" };
  return result;
});`),
      "web/user.ts": FRONTEND,
    });
    const r = check(root);
    expect(codes(r)).toEqual([]);
    expect(r.exitCode).toBe(EXIT.ok);
    expect(r.contracts.map((c) => [c.ref, c.bindings, c.status])).toEqual([
      ["CON-001@2", 1, "pass"],
      ["CON-002@1", 2, "pass"],
    ]);
  });

  it("renaming private local variables does not produce a violation", () => {
    const handler = (row: string, result: string) => `
// @hivelink CON-002@1
app.get("/api/users/:userId", async (_req) => {
  const ${row} = { id: "u1", mail: "ada@example.com" };
  const ${result}: User = { userId: ${row}.id, email: ${row}.mail, role: "student" };
  return ${result};
});`;
    const a = check(project({ "api.ts": BACKEND(handler("row", "result")) }));
    const b = check(project({ "api.ts": BACKEND(handler("dbRecord", "userOut")) }));
    expect([a.exitCode, b.exitCode]).toEqual([0, 0]);
    expect(b.diagnostics).toEqual(a.diagnostics);
  });

  it("is deterministic: the same code gives the same report", () => {
    const root = project({ "api.ts": BACKEND("") });
    expect(JSON.stringify(check(root).diagnostics)).toBe(JSON.stringify(check(root).diagnostics));
  });
});

describe("hivelink check: incompatible code fails with exact diagnostics", () => {
  it("property: uid instead of userId", () => {
    const root = project({ "api/user.ts": `// @hivelink CON-001@2\nexport interface User { uid: string; email: string; role: "admin" | "student" | "teacher" }\n` });
    const r = check(root);
    expect(r.exitCode).toBe(EXIT.violations);
    const d = r.diagnostics.find((x) => x.code === "MISSING_PROPERTY")!;
    expect(d).toMatchObject({ severity: "error", contract: "CON-001@2", file: "api/user.ts", line: 2, path: "$.userId", observed: "uid (not in the contract)", producers: ["api"], consumers: ["web"] });
    expect(d.remedy).toMatch(/Rename uid to userId/);
    expect(r.diagnostics.find((x) => x.code === "EXTRA_PROPERTY")).toMatchObject({ severity: "warning", path: "$.uid" });
  });

  it("type: userId is a number", () => {
    const r = check(project({ "user.ts": `// @hivelink CON-001@2\nexport type User = { userId: number; email: string; role: "admin" | "student" | "teacher" };\n` }));
    expect(r.exitCode).toBe(1);
    expect(r.diagnostics.find((x) => x.code === "TYPE_MISMATCH")).toMatchObject({ path: "$.userId", expected: "string", observed: "number" });
  });

  it("enum: an extra role value, and a plain string", () => {
    const extra = check(project({ "u.ts": `// @hivelink CON-001@2\nexport interface User { userId: string; email: string; role: "admin" | "student" | "teacher" | "guest" }\n` }));
    expect(extra.diagnostics.find((x) => x.code === "ENUM_MISMATCH")?.message).toMatch(/code allows "guest"/);
    const loose = check(project({ "u.ts": `// @hivelink CON-001@2\nexport interface User { userId: string; email: string; role: string }\n` }));
    expect(loose.diagnostics.find((x) => x.code === "ENUM_MISMATCH")?.message).toMatch(/allows any string/);
    expect([extra.exitCode, loose.exitCode]).toEqual([1, 1]);
  });

  it("enum declared as a TypeScript enum is compared by value", () => {
    const ok = check(project({ "role.ts": `export enum Role { Admin = "admin", Student = "student", Teacher = "teacher" }\n// @hivelink CON-001@2\nexport interface User { userId: string; email: string; role: Role }\n` }));
    expect(codes(ok)).toEqual([]);
  });

  it("required in the contract but optional in code", () => {
    const r = check(project({ "u.ts": `// @hivelink CON-001@2\nexport interface User { userId?: string; email: string; role: "admin" | "student" | "teacher" }\n` }));
    expect(r.diagnostics.find((x) => x.code === "OPTIONALITY")).toMatchObject({ severity: "error", path: "$.userId" });
  });

  it("endpoint: wrong method, wrong path, and a handler that returns uid", () => {
    const r = check(
      project({
        "api.ts": BACKEND(`
// @hivelink CON-002@1
app.post("/api/users/:userId", async () => ({ userId: "u", email: "e", role: "admin" as const }));
// @hivelink CON-002@1
app.get("/api/user/:id", async () => ({ userId: "u", email: "e", role: "admin" as const }));
// @hivelink CON-002@1
app.get("/api/users/:userId", async () => ({ uid: "u", email: "e", role: "admin" as const }));`),
      }),
    );
    expect(r.exitCode).toBe(1);
    expect(codes(r)).toEqual(["METHOD_MISMATCH", "PATH_MISMATCH", "MISSING_PROPERTY"]);
    const byLine = (code: string) => r.diagnostics.find((d) => d.code === code)?.line;
    expect([byLine("METHOD_MISMATCH"), byLine("PATH_MISMATCH"), byLine("MISSING_PROPERTY")]).toEqual([7, 9, 11]);
  });

  it("a returned value may be narrower than the contract (role: admin) but not outside it (role: guest)", () => {
    const ok = check(project({ "api.ts": BACKEND(`\n// @hivelink CON-002@1\napp.get("/api/users/:userId", async () => ({ userId: "u", email: "e", role: "admin" as const }));`) }));
    expect(codes(ok)).toEqual([]);
    const bad = check(project({ "api.ts": BACKEND(`\n// @hivelink CON-002@1\napp.get("/api/users/:userId", async () => ({ userId: "u", email: "e", role: "guest" as const }));`) }));
    expect(codes(bad)).toEqual(["ENUM_MISMATCH"]);
  });

  it("consumer: fetch to the wrong path", () => {
    const r = check(project({ "web.ts": FRONTEND.replace("/api/users/", "/api/members/") }));
    expect(r.diagnostics.find((x) => x.code === "PATH_MISMATCH")).toMatchObject({ expected: "/api/users/{userId}", observed: "{}/api/members/{}" });
  });

  it("stale contract: code still bound to a superseded version", () => {
    const r = check(project({ "u.ts": `// @hivelink CON-001@1\nexport interface User { id: string }\n` }));
    expect(r.exitCode).toBe(1);
    const d = r.diagnostics.find((x) => x.code === "STALE_CONTRACT")!;
    expect(d).toMatchObject({ expected: "CON-001@2", observed: "CON-001@1", line: 2 });
    expect(d.remedy).toMatch(/BREAKING \$\.userId/);
  });

  it("unapproved and unknown contract versions", () => {
    const r = check(project({ "u.ts": `// @hivelink CON-003@1\nexport interface A { a: string }\n// @hivelink CON-009@1\nexport interface B { b: string }\n` }));
    expect(codes(r)).toEqual(["UNAPPROVED_CONTRACT", "UNKNOWN_CONTRACT"]);
  });
});

describe("hivelink check: honesty about what was not checked", () => {
  it("an any-typed field is reported unverified: passes by default, fails with --strict", () => {
    const root = project({ "u.ts": `// @hivelink CON-001@2\nexport interface User { userId: any; email: string; role: "admin" | "student" | "teacher" }\n` });
    const normal = check(root);
    expect(normal.exitCode).toBe(0);
    expect(normal.diagnostics.find((d) => d.code === "UNVERIFIABLE")).toMatchObject({ severity: "unverified", path: "$.userId" });
    expect(check(root, { strict: true }).exitCode).toBe(1);
  });

  it("contracts with no bound code are listed as not checked, never as passed", () => {
    const r = check(project({ "index.ts": "export const x = 1;\n" }));
    expect(r.exitCode).toBe(0);
    expect(r.contracts.every((c) => c.status === "unverified")).toBe(true);
    expect(r.diagnostics.filter((d) => d.code === "UNBOUND_CONTRACT").map((d) => d.contract)).toEqual(["CON-001@2", "CON-002@1"]);
  });

  it("a stale snapshot (room unreachable) and an outdated lock are explicit", () => {
    const root = project({ "index.ts": "export const x = 1;\n" });
    const offline = check(root, { contracts: { ...SET, source: { ...SET.source, kind: "lock" } }, liveError: "OFFLINE" });
    expect(offline.diagnostics.find((d) => d.code === "SNAPSHOT_STALE")?.severity).toBe("unverified");
    expect(check(root, { contracts: { ...SET, source: { ...SET.source, kind: "lock" } }, liveError: "OFFLINE", strict: true }).exitCode).toBe(1);
    const oldLock: ContractSet = { ...SET, contracts: SET.contracts.slice(1) };
    expect(check(root, { lock: oldLock }).diagnostics.find((d) => d.code === "LOCK_STALE")?.severity).toBe("warning");
  });
});

describe("generated types, lock and contract tests", () => {
  it("generated types bind automatically and code that misuses them fails", () => {
    const good = project({ "api.ts": `import type { User } from "./hivelink.contracts.js";\nexport function make(): User { return { userId: "u", email: "e", role: "teacher" }; }\n` }, true);
    expect(codes(check(good))).toEqual([]);
    const bad = project({ "api.ts": `import type { User } from "./hivelink.contracts.js";\nexport function make(): User { return { uid: "u", email: "e", role: "teacher" }; }\n` }, true);
    const r = check(bad);
    expect(r.exitCode).toBe(1);
    expect(r.diagnostics.find((d) => d.code === "TS_ERROR")).toMatchObject({ file: "api.ts", line: 2 });
    expect(r.diagnostics.find((d) => d.code === "TS_ERROR")?.message).toMatch(/uid/);
  });

  it("the generated module has the agreed shapes and version tags", () => {
    const text = generateTypes(SET);
    expect(text).toContain('/** @hivelink CON-001@2 (User; producers: api; consumers: web) */\nexport type User = {\n  userId: string;\n  email: string;\n  role: "admin" | "student" | "teacher";\n};');
    expect(text).toContain('export const GetApiUsersUserId = { contract: "CON-002@1", method: "GET", path: "/api/users/{userId}" } as const;');
    expect(text).toContain("export type GetApiUsersUserIdResponse = User;");
    expect(generateTypes(SET)).toBe(text);
  });

  it("an out-of-date generated file is reported", () => {
    const root = project({ [TYPES_FILE]: "// old\n" });
    expect(check(root).diagnostics.find((d) => d.code === "TYPES_OUTDATED")).toBeTruthy();
  });

  it("the lock round-trips and drives offline checks", () => {
    const root = project({ "u.ts": `// @hivelink CON-001@2\nexport interface User { uid: string; email: string; role: "admin" | "student" | "teacher" }\n` });
    writeFileSync(join(root, "hivelink.contracts.json"), lockText(SET));
    const lock = readLock(root)!;
    expect(lock.source.kind).toBe("lock");
    expect(lock.contracts).toEqual(SET.contracts);
    expect(check(root, { contracts: lock }).exitCode).toBe(1);
  });

  it("validates real values against a contract with JSON Schema (consumer/provider contract test)", () => {
    expect(validateValue(SET, "CON-002@1", { userId: "u1", email: "a@b.c", role: "admin" })).toEqual({ valid: true, errors: [] });
    const bad = validateValue(SET, "CON-002@1", { uid: "u1", email: "a@b.c", role: "guest" });
    expect(bad.valid).toBe(false);
    expect(bad.errors.map((e) => e.message).join(" ")).toMatch(/userId/);
    expect(() => assertMatchesContract(SET, "CON-001@2", { userId: 1, email: "x", role: "admin" })).toThrow(/\/userId: must be string/);
    expect(() => validateValue(SET, "CON-001@1", {})).toThrow(/not the approved version/);
  });
});
