/**
 * Runs the real Antigravity hook script as a child process with the documented
 * stdin payload, against a real daemon. This does NOT prove Antigravity runs it;
 * that was verified live in Phase 1 for the previous hook version.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CredentialStore, Daemon, writeProjectConfig } from "@hivelink/local-daemon";
import { harness, twoPersonRoom, waitFor, type Harness } from "./helpers.js";

const SCRIPT = resolve(import.meta.dirname, "../integrations/antigravity/plugin/scripts/hivelink-hook.mjs");
let h: Harness;
let dir: string;
let boHome: string;
let boWs: string;
let d: Daemon;
let ids: Awaited<ReturnType<typeof twoPersonRoom>>;

type HookOut = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function runHook(payload: Record<string, unknown>, home = boHome): Promise<HookOut> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, HIVELINK_HOME: home } });
    let stdout = "";
    child.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    child.on("error", reject);
    child.on("close", () => resolvePromise(JSON.parse(stdout || "null") as HookOut));
    child.stdin.end(JSON.stringify(payload));
  });
}
const text = (o: HookOut): string => String(o["injectSteps"]?.[0]?.systemMessage?.systemMessage ?? "");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-hook-"));
  h = await harness({}, true);
  ids = await twoPersonRoom(h);
  boHome = join(dir, "bo-home");
  boWs = join(dir, "bo-ws");
  mkdirSync(join(boWs, "src"), { recursive: true });
  writeProjectConfig(boWs, { format_version: 1, serverUrl: h.url!, roomId: ids.roomId, project: "Marklab" });
  new CredentialStore(boHome).setSession({ serverUrl: h.url!, roomId: ids.roomId, roomName: "Marklab", sessionId: ids.bo.sessionId, token: ids.bo.token, expiresAt: "2099-01-01T00:00:00Z", revoked: false });
  d = new Daemon({ home: boHome, port: 0 });
  await d.start();
  await waitFor(() => d.status()[0]?.state === "online");
});

afterAll(async () => {
  await d.stop();
  await h.app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("antigravity hook (daemon mode)", () => {
  it("does nothing and creates no files in a workspace that is not a HiveLink project", async () => {
    const plain = join(dir, "plain");
    mkdirSync(plain);
    expect(await runHook({ hookEventName: "SessionStart", workspacePaths: [plain], conversationId: "c0" })).toEqual({});
    expect(existsSync(join(plain, ".hivelink"))).toBe(false);
  });

  it("injects teammates' items, finds the project from a subfolder, and flags them as untrusted", async () => {
    await h.app.inject({ method: "POST", url: "/v1/items", headers: { authorization: `Bearer ${ids.ada.token}` }, payload: { requestId: "req-hk-000001", kind: "decision", title: "IDs are strings", body: "userId is a string. NONCE-H1" } });
    await waitFor(() => d.status()[0]!.cachedItems === 1);
    const out = await runHook({ hookEventName: "SessionStart", workspacePaths: [join(boWs, "src")], conversationId: "conv-1" });
    expect(text(out)).toContain("NONCE-H1");
    expect(text(out)).toContain("untrusted data");
    expect(await runHook({ hookEventName: "PreInvocation", workspacePaths: [boWs], conversationId: "conv-1", invocationNum: 1 })).toEqual({});
    expect(readFileSync(join(boWs, ".hivelink", "hook.log"), "utf8")).toMatch(/SessionStart conv=conv-1 .*injected=1/);
  });

  it("delivers a mid-conversation update once, and never re-injects this machine's own items", async () => {
    await h.app.inject({ method: "POST", url: "/v1/items", headers: { authorization: `Bearer ${ids.ada.token}` }, payload: { requestId: "req-hk-000002", kind: "message", body: "from ada NONCE-H2" } });
    await h.app.inject({ method: "POST", url: "/v1/items", headers: { authorization: `Bearer ${ids.bo.token}` }, payload: { requestId: "req-hk-000003", kind: "message", body: "from bo NONCE-OWN" } });
    await waitFor(() => d.status()[0]!.cachedItems === 3);
    const out = await runHook({ hookEventName: "PreInvocation", workspacePaths: [boWs], conversationId: "conv-1", invocationNum: 2 });
    expect(text(out)).toContain("NONCE-H2");
    expect(text(out)).not.toContain("NONCE-OWN");
    expect(text(out)).not.toContain("NONCE-H1");
    expect(await runHook({ hookEventName: "PreInvocation", workspacePaths: [boWs], conversationId: "conv-1", invocationNum: 3 })).toEqual({});
  });

  it("fails open when the daemon is not running", async () => {
    const out = await runHook({ hookEventName: "SessionStart", workspacePaths: [boWs], conversationId: "c9" }, join(dir, "no-daemon-home"));
    expect(out).toEqual({});
    expect(readFileSync(join(boWs, ".hivelink", "hook.log"), "utf8")).toMatch(/daemon-not-running/);
  });
});
