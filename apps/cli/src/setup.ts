import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "@hivelink/local-daemon";

export const MCP_ENTRY = "hivelink";

export interface SetupOptions {
  configDir?: string;
  plugin: boolean;
  remove: boolean;
  /** For tests: skip running agy. */
  agyPath?: string | null;
}

export interface SetupResult {
  mcpConfig: string;
  backup?: string;
  changed: boolean;
  plugin: "installed" | "uninstalled" | "skipped" | "agy-not-found" | "failed";
  notes: string[];
}

function findAgy(): string | undefined {
  const candidate = join(homedir(), ".gemini", "bin", process.platform === "win32" ? "agy.exe" : "agy");
  return existsSync(candidate) ? candidate : undefined;
}

function adapterBinPath(): string {
  return fileURLToPath(import.meta.resolve("@hivelink/mcp-server/bin"));
}

export function pluginDir(): string {
  // apps/cli/dist -> repository root. Packaging (Phase 7) will ship the plugin with the CLI.
  return fileURLToPath(new URL("../../../integrations/antigravity/plugin", import.meta.url));
}

/**
 * Adds or removes the single `hivelink` MCP server entry in Antigravity's
 * mcp_config.json, preserving every other entry, after writing a timestamped
 * backup. The entry contains no secrets: the adapter gets identity from the daemon.
 */
export function setupAntigravity(opts: SetupOptions): SetupResult {
  const dir = opts.configDir ?? join(homedir(), ".gemini", "config");
  const file = join(dir, "mcp_config.json");
  const notes: string[] = [];
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  let cfg: { mcpServers?: Record<string, unknown> } & Record<string, unknown> = {};
  if (raw.trim()) {
    try {
      cfg = JSON.parse(raw) as typeof cfg;
    } catch {
      throw new Error(`${file} is not valid JSON; not modifying it. Fix or move it, then retry.`);
    }
  }
  const servers = { ...(cfg.mcpServers ?? {}) };
  const entry = { command: process.execPath, args: [adapterBinPath()] };
  let changed = false;
  if (opts.remove) {
    if (MCP_ENTRY in servers) {
      delete servers[MCP_ENTRY];
      changed = true;
    }
  } else if (JSON.stringify(servers[MCP_ENTRY]) !== JSON.stringify(entry)) {
    servers[MCP_ENTRY] = entry;
    changed = true;
  }
  let backup: string | undefined;
  if (changed) {
    if (existsSync(file)) {
      backup = `${file}.hivelink-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      copyFileSync(file, backup);
    }
    writeJsonAtomic(file, { ...cfg, mcpServers: servers });
  }

  let plugin: SetupResult["plugin"] = "skipped";
  if (opts.plugin) {
    const agy = opts.agyPath === null ? undefined : (opts.agyPath ?? findAgy());
    if (!agy) {
      plugin = "agy-not-found";
      notes.push(`Antigravity CLI (agy) not found. Install the plugin manually: agy plugin install "${pluginDir()}"`);
    } else {
      try {
        execFileSync(agy, opts.remove ? ["plugin", "uninstall", "hivelink"] : ["plugin", "install", pluginDir()], { stdio: "pipe", timeout: 60_000 });
        plugin = opts.remove ? "uninstalled" : "installed";
      } catch (e) {
        plugin = "failed";
        notes.push(`agy plugin ${opts.remove ? "uninstall" : "install"} failed: ${e instanceof Error ? e.message.split("\n")[0] : "unknown"}`);
      }
    }
  }
  return { mcpConfig: file, ...(backup ? { backup } : {}), changed, plugin, notes };
}
