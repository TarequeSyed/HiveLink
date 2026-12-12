/**
 * Runs the real Antigravity hook script as a child process, feeding it the
 * documented stdin payload shape and checking the documented stdout contract.
 * This does NOT prove Antigravity invokes it; that needs the live IDE test.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer, generateDevTokenFile, TokenRegistry } from "@hivelink/server";
import { HiveLinkClient } from "@hivelink/protocol";

const SCRIPT = resolve(import.meta.dirname, "../integrations/antigravity/plugin/scripts/hivelink-hook.mjs");

let app: FastifyInstance;
let url: string;
let ws: string;
let tokenA: string;
let tokenB: string;

type HookResult = { status: number | null; out: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

// Async spawn: the test server lives in this process, so the event loop must stay free.
function runHook(payload: Record<string, unknown>): Promise<HookResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [SCRIPT]);
    let stdout = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.on("error", reject);
    child.on("close", (status) => {
      resolvePromise({ status, out: JSON.parse(stdout || "null") as Record<string, any> }); // eslint-disable-line @typescript-eslint/no-explicit-any
    });
    child.stdin.end(JSON.stringify({ workspacePaths: [ws], ...payload }));
  });
}

function connect(serverUrl: string, tokenFile: string) {
  mkdirSync(join(ws, ".hivelink"), { recursive: true });
  writeFileSync(join(ws, ".hivelink", "connection.json"), JSON.stringify({ serverUrl, tokenFile }));
}

beforeAll(async () => {
  const creds = generateDevTokenFile();
  tokenA = creds.sessions[0]!.token;
  tokenB = creds.sessions[1]!.token;
  app = await buildServer({ tokens: new TokenRegistry(creds) });
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  ws = mkdtempSync(join(tmpdir(), "hivelink-hook-"));
});

afterAll(async () => {
  await app.close();
  rmSync(ws, { recursive: true, force: true });
});

describe("antigravity hook script", () => {
  it("fails open with {} and creates no files in a workspace that is not connected", async () => {
    const r = await runHook({ hookEventName: "SessionStart" });
    expect(r.status).toBe(0);
    expect(r.out).toEqual({});
    // The plugin is installed globally, so it must not touch unrelated workspaces.
    expect(existsSync(join(ws, ".hivelink"))).toBe(false);
  });

  it("injects teammates' decisions as a system message at SessionStart, flagged as untrusted", async () => {
    const tokenFile = join(ws, "b.token");
    writeFileSync(tokenFile, tokenB);
    connect(url, tokenFile);
    await new HiveLinkClient({ serverUrl: url, token: tokenA }).post({
      requestId: "req-hook-0001",
      kind: "decision",
      title: "IDs are strings",
      body: "userId is a string everywhere.",
    });
    const r = await runHook({ hookEventName: "SessionStart" });
    const text: string = r.out["injectSteps"][0].systemMessage.systemMessage;
    expect(text).toContain("IDs are strings");
    expect(text).toContain("untrusted data");
  });

  it("throttles PreInvocation polling, then delivers only new items after the window", async () => {
    const first = await runHook({ hookEventName: "PreInvocation", invocationNum: 1 });
    expect(first.out).toEqual({}); // state written by SessionStart, within 15s window
    const statePath = join(ws, ".hivelink", "hook-state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as { lastRevision: number };
    writeFileSync(statePath, JSON.stringify({ ...state, lastPollMs: 0 }));
    await new HiveLinkClient({ serverUrl: url, token: tokenA }).post({
      requestId: "req-hook-0002",
      kind: "message",
      body: "Backend endpoint is ready.",
    });
    const second = await runHook({ hookEventName: "PreInvocation", invocationNum: 2 });
    const text: string = second.out["injectSteps"][0].systemMessage.systemMessage;
    expect(text).toContain("Backend endpoint is ready.");
    expect(text).not.toContain("IDs are strings");
  });

  it("regression: a message posted before SessionStart is delivered, not skipped by the cursor", async () => {
    // Live-test finding: SessionStart fetched decisions only but advanced the cursor to the
    // room revision, so a message posted just before the session started was never injected.
    const tokenFile = join(ws, "b.token");
    connect(url, tokenFile);
    const statePath = join(ws, ".hivelink", "hook-state.json");
    const before = JSON.parse(readFileSync(statePath, "utf8")) as { lastRevision: number };
    await new HiveLinkClient({ serverUrl: url, token: tokenA }).post({
      requestId: "req-hook-0003",
      kind: "message",
      body: "posted before session start NONCE-PRESTART",
    });
    const start = await runHook({ hookEventName: "SessionStart" });
    const text: string = start.out["injectSteps"][0].systemMessage.systemMessage;
    expect(text).toContain("NONCE-PRESTART");
    expect(text).toContain("IDs are strings"); // decisions re-surfaced as baseline context
    const after = JSON.parse(readFileSync(statePath, "utf8")) as { lastRevision: number };
    expect(after.lastRevision).toBeGreaterThan(before.lastRevision);
  });

  it("regression: a truncated page advances the cursor only past delivered items", async () => {
    const tokenFile = join(ws, "b.token");
    connect(url, tokenFile);
    const statePath = join(ws, ".hivelink", "hook-state.json");
    const client = new HiveLinkClient({ serverUrl: url, token: tokenA });
    for (let i = 0; i < 12; i++) {
      await client.post({ requestId: `req-hook-bulk-${i}`, kind: "message", body: `bulk NONCE-BULK-${i}` });
    }
    writeFileSync(statePath, JSON.stringify({ ...JSON.parse(readFileSync(statePath, "utf8")), lastPollMs: 0 }));
    const first = await runHook({ hookEventName: "PreInvocation" });
    const t1: string = first.out["injectSteps"][0].systemMessage.systemMessage;
    expect(t1).toContain("NONCE-BULK-9");
    expect(t1).not.toContain("NONCE-BULK-10");
    expect(t1).toContain("more items available");
    writeFileSync(statePath, JSON.stringify({ ...JSON.parse(readFileSync(statePath, "utf8")), lastPollMs: 0 }));
    const second = await runHook({ hookEventName: "PreInvocation" });
    const t2: string = second.out["injectSteps"][0].systemMessage.systemMessage;
    expect(t2).toContain("NONCE-BULK-10");
    expect(t2).toContain("NONCE-BULK-11");
  });

  it("never sends the token to the model and never throws when the server is down", async () => {
    const tokenFile = join(ws, "b.token");
    connect("http://127.0.0.1:1", tokenFile);
    const r = await runHook({ hookEventName: "SessionStart" });
    expect(r.status).toBe(0);
    expect(r.out).toEqual({});
    expect(JSON.stringify(r.out)).not.toContain(tokenB);
  });
});
