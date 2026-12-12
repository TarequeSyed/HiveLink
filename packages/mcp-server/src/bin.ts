#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HiveLinkClient } from "@hivelink/protocol";
import { createHiveLinkMcpServer } from "./index.js";

const serverUrl = process.env["HIVELINK_SERVER_URL"];
const tokenFile = process.env["HIVELINK_TOKEN_FILE"];
const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : process.env["HIVELINK_TOKEN"];
/** Optional non-secret diagnostics file: host client info, roots support, cwd. Never the token. */
const diagLog = process.env["HIVELINK_ADAPTER_LOG"];

function diag(event: Record<string, unknown>): void {
  if (!diagLog) return;
  try {
    appendFileSync(diagLog, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...event }) + "\n");
  } catch {
    // Diagnostics must never break the adapter.
  }
}

if (!serverUrl || !token) {
  // stdout is reserved for the MCP protocol, so diagnostics go to stderr.
  process.stderr.write("hivelink-mcp: HIVELINK_SERVER_URL and HIVELINK_TOKEN_FILE (or HIVELINK_TOKEN) must be set\n");
  process.exit(2);
}

const mcp = createHiveLinkMcpServer(new HiveLinkClient({ serverUrl, token }));
mcp.server.oninitialized = () => {
  const caps = mcp.server.getClientCapabilities();
  diag({ event: "initialized", client: mcp.server.getClientVersion(), rootsSupported: Boolean(caps?.roots), cwd: process.cwd() });
  if (caps?.roots) {
    mcp.server
      .listRoots()
      .then((r) =>
        diag({
          event: "roots",
          roots: r.roots.map((x) => (x.uri.startsWith("file:") ? fileURLToPath(x.uri) : x.uri)),
        }),
      )
      .catch((e: unknown) => diag({ event: "roots-error", message: e instanceof Error ? e.message : "unknown" }));
  }
};
diag({ event: "start", cwd: process.cwd() });
await mcp.connect(new StdioServerTransport());
