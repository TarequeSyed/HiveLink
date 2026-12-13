import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupAntigravity } from "@hivelink/cli";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hivelink-setup-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, "mcp_config.json");
const read = () => JSON.parse(readFileSync(file(), "utf8")) as { mcpServers: Record<string, { command: string; args: string[]; env?: unknown }>; other?: unknown };

describe("hivelink setup antigravity (temp config dir, plugin skipped)", () => {
  it("adds one secret-free entry, keeps unrelated settings, and backs up the old file", () => {
    writeFileSync(file(), JSON.stringify({ other: { keep: true }, mcpServers: { firebase: { command: "npx", args: ["firebase"] } } }));
    const r = setupAntigravity({ configDir: dir, plugin: false, remove: false });
    expect(r.changed).toBe(true);
    const cfg = read();
    expect(cfg.other).toEqual({ keep: true });
    expect(cfg.mcpServers["firebase"]).toEqual({ command: "npx", args: ["firebase"] });
    expect(cfg.mcpServers["hivelink"]?.args[0]).toMatch(/mcp-server[\\/]dist[\\/]bin\.js$/);
    expect(cfg.mcpServers["hivelink"]?.env).toBeUndefined();
    expect(readFileSync(file(), "utf8")).not.toMatch(/hl_|token|Bearer/i);
    expect(readdirSync(dir).filter((f) => f.includes("hivelink-backup"))).toHaveLength(1);
    expect(setupAntigravity({ configDir: dir, plugin: false, remove: false }).changed).toBe(false);
  });

  it("handles an empty (0-byte) file, and --remove deletes only its own entry", () => {
    writeFileSync(file(), "");
    setupAntigravity({ configDir: dir, plugin: false, remove: false });
    const cfg = read();
    cfg.mcpServers["mine"] = { command: "x", args: [] };
    writeFileSync(file(), JSON.stringify(cfg));
    const r = setupAntigravity({ configDir: dir, plugin: false, remove: true });
    expect(r.changed).toBe(true);
    expect(Object.keys(read().mcpServers)).toEqual(["mine"]);
  });

  it("refuses to touch a config file that is not valid JSON", () => {
    writeFileSync(file(), "{ not json");
    expect(() => setupAntigravity({ configDir: dir, plugin: false, remove: false })).toThrow(/not valid JSON/);
    expect(readFileSync(file(), "utf8")).toBe("{ not json");
  });

  it("falls back to copying the plugin when agy cannot replace a locked plugin folder (seen live on Windows)", () => {
    const fake = join(dir, "fake-agy.mjs");
    writeFileSync(fake, "console.error(\"Error: failed to copy plugin: rename C:\\\\x\\\\.install-1 C:\\\\x\\\\hivelink: Access is denied\"); process.exit(1);");
    // Leftovers from the failed attempt, plus an old copy, both get replaced.
    mkdirSync(join(dir, "plugins", ".install-1043468870"), { recursive: true });
    mkdirSync(join(dir, "plugins", "hivelink"), { recursive: true });
    writeFileSync(join(dir, "plugins", "hivelink", "stale.txt"), "old");
    const r = setupAntigravity({ configDir: dir, plugin: true, remove: false, agyPath: process.execPath, agyPrefixArgs: [fake] });
    expect(r.plugin).toBe("installed");
    expect(r.notes[0]).toMatch(/copied the plugin into place directly/);
    expect(existsSync(join(dir, "plugins", "hivelink", "plugin.json"))).toBe(true);
    expect(existsSync(join(dir, "plugins", "hivelink", "hooks.json"))).toBe(true);
    expect(existsSync(join(dir, "plugins", "hivelink", "stale.txt"))).toBe(false);
    expect(existsSync(join(dir, "plugins", ".install-1043468870"))).toBe(false);
  });

  it("shows agy's real error instead of 'Command failed'", () => {
    const fake = join(dir, "fake-agy.mjs");
    writeFileSync(fake, "console.error(\"Error: not signed in\"); process.exit(1);");
    const r = setupAntigravity({ configDir: dir, plugin: true, remove: false, agyPath: process.execPath, agyPrefixArgs: [fake] });
    expect(r.plugin).toBe("failed");
    expect(r.notes[0]).toMatch(/not signed in/);
    expect(r.notes[0]).not.toMatch(/Command failed/);
  });

  it("reports when the Antigravity CLI is unavailable instead of failing", () => {
    const r = setupAntigravity({ configDir: dir, plugin: true, remove: false, agyPath: null });
    expect(r.plugin).toBe("agy-not-found");
    expect(r.notes[0]).toMatch(/agy plugin install/);
  });
});
