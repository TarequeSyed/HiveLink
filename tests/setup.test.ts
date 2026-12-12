import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  it("reports when the Antigravity CLI is unavailable instead of failing", () => {
    const r = setupAntigravity({ configDir: dir, plugin: true, remove: false, agyPath: null });
    expect(r.plugin).toBe("agy-not-found");
    expect(r.notes[0]).toMatch(/agy plugin install/);
  });
});
