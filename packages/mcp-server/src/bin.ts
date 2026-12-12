#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HiveLinkClient } from "@hivelink/protocol";
import { createHiveLinkMcpServer } from "./index.js";

const serverUrl = process.env["HIVELINK_SERVER_URL"];
const tokenFile = process.env["HIVELINK_TOKEN_FILE"];
const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : process.env["HIVELINK_TOKEN"];

if (!serverUrl || !token) {
  // stdout is reserved for the MCP protocol, so diagnostics go to stderr.
  process.stderr.write("hivelink-mcp: HIVELINK_SERVER_URL and HIVELINK_TOKEN_FILE (or HIVELINK_TOKEN) must be set\n");
  process.exit(2);
}

const server = createHiveLinkMcpServer(new HiveLinkClient({ serverUrl, token }));
await server.connect(new StdioServerTransport());
