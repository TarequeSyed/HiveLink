import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "@hivelink/local-daemon";

export const MCP_ENTRY = "hivelink";

export interface SetupOptions {
  configDir?: string;
  plugin: boolean;
  remove: boolean;
  /** For tests: skip running agy. */
  agyPath?: string | null;
  /** For tests: arguments placed before agy's own (e.g. a script when agyPath is node). */
  agyPrefixArgs?: string[];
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

/** agy prints the useful part on stderr; execFileSync's message only says "Command failed". */
export function agyErrorText(e: unknown): string {
  const err = e as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string };
  const text = [err.stderr, err.stdout].map((b) => (b ? b.toString() : "")).join("\n").trim();
  const line = text.split(/\r?\n/).find((l) => /error|denied|failed/i.test(l)) ?? text.split(/\r?\n/)[0];
  return (line || err.message?.split("\n")[0] || "unknown error").trim().slice(0, 400);
}

/** Copies the plugin folder into Antigravity's plugins directory, replacing an old copy and install leftovers. */
export function copyPluginDirectly(pluginsDir: string, source = pluginDir()): { ok: boolean; error?: string } {
  try {
    mkdirSync(pluginsDir, { recursive: true });
    for (const name of readdirSync(pluginsDir)) {
      if (!name.startsWith(".install-")) continue;
      try {
        rmSync(join(pluginsDir, name), { recursive: true, force: true });
      } catch {
        /* leftover from a failed install that Antigravity still holds; harmless */
      }
    }
    const target = join(pluginsDir, "hivelink");
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      // Antigravity holds the folder open (EBUSY/EPERM, seen live on Windows). Removing the folder fails,
      // but overwriting the files inside it works, so update in place.
    }
    cpSync(source, target, { recursive: true, force: true });
    return { ok: existsSync(join(target, "plugin.json")) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function adapterBinPath(): string {
  return fileURLToPath(import.meta.resolve("@hivelink/mcp-server/bin"));
}

/** Finds the Antigravity plugin by walking up: the repository layout and the npm package both have integrations/ at the top. */
export function pluginDir(start = dirname(fileURLToPath(import.meta.url))): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    const c = join(dir, "integrations", "antigravity", "plugin");
    if (existsSync(join(c, "plugin.json"))) return c;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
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
        execFileSync(agy, [...(opts.agyPrefixArgs ?? []), ...(opts.remove ? ["plugin", "uninstall", "hivelink"] : ["plugin", "install", pluginDir()])], { stdio: "pipe", timeout: 60_000 });
        plugin = opts.remove ? "uninstalled" : "installed";
      } catch (e) {
        const detail = agyErrorText(e);
        if (!opts.remove && /access is denied|EPERM|EBUSY/i.test(detail)) {
          // Seen live on Windows: agy's final rename fails while Antigravity holds the old plugin folder.
          // Copying the plugin into place directly worked, and agy then lists it normally.
          const r = copyPluginDirectly(join(dir, "plugins"));
          plugin = r.ok ? "installed" : "failed";
          notes.push(
            r.ok
              ? "agy could not replace the plugin folder (Antigravity probably has it open), so HiveLink copied the plugin into place directly. Reload Antigravity."
              : `Plugin install failed: ${detail}. Close Antigravity completely (including the tray icon) and run this again. ${r.error ?? ""}`.trim(),
          );
        } else {
          plugin = "failed";
          notes.push(`agy plugin ${opts.remove ? "uninstall" : "install"} failed: ${detail}`);
        }
      }
    }
  }
  return { mcpConfig: file, ...(backup ? { backup } : {}), changed, plugin, notes };
}
