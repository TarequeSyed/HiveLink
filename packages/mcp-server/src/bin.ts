#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HiveLinkClient, HiveLinkError } from "@hivelink/protocol";
import { daemonClientFor, hivelinkHome, readDaemonInfo } from "@hivelink/local-daemon";
import { createHiveLinkMcpServer, type ClientProvider } from "./index.js";

/**
 * Two modes:
 * - Daemon mode (default): identity comes from the local daemon's agent session for
 *   the room of this workspace. The workspace is HIVELINK_WORKSPACE or the process
 *   working directory (Antigravity starts the adapter in the workspace folder).
 * - Direct mode: HIVELINK_SERVER_URL plus HIVELINK_TOKEN_FILE (or HIVELINK_TOKEN), an
 *   agent session token. For CI or headless use without a daemon.
 */
const serverUrl = process.env["HIVELINK_SERVER_URL"];
const tokenFile = process.env["HIVELINK_TOKEN_FILE"];
const directToken = tokenFile ? readFileSync(tokenFile, "utf8").trim() : process.env["HIVELINK_TOKEN"];
const workspace = process.env["HIVELINK_WORKSPACE"] ?? process.cwd();
const home = hivelinkHome();
/** Optional non-secret diagnostics file: host client info, roots support, cwd. Never a token. */
const diagLog = process.env["HIVELINK_ADAPTER_LOG"];

function diag(event: Record<string, unknown>): void {
  if (!diagLog) return;
  try {
    appendFileSync(diagLog, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...event }) + "\n");
  } catch {
    // Diagnostics must never break the adapter.
  }
}

let provider: ClientProvider;
if (serverUrl && directToken) {
  provider = new HiveLinkClient({ serverUrl, token: directToken });
} else {
  provider = () => {
    const info = readDaemonInfo(home);
    if (!info) throw new HiveLinkError("OFFLINE", "The HiveLink daemon is not running on this machine. Run: hivelink daemon start");
    return daemonClientFor(info, workspace);
  };
}

const mcp = createHiveLinkMcpServer(provider);
mcp.server.oninitialized = () => {
  const caps = mcp.server.getClientCapabilities();
  diag({ event: "initialized", mode: serverUrl ? "direct" : "daemon", client: mcp.server.getClientVersion(), rootsSupported: Boolean(caps?.roots), cwd: process.cwd() });
  if (caps?.roots) {
    mcp.server
      .listRoots()
      .then((r) => diag({ event: "roots", roots: r.roots.map((x) => (x.uri.startsWith("file:") ? fileURLToPath(x.uri) : x.uri)) }))
      .catch((e: unknown) => diag({ event: "roots-error", message: e instanceof Error ? e.message : "unknown" }));
  }
};
diag({ event: "start", cwd: process.cwd() });
await mcp.connect(new StdioServerTransport());
