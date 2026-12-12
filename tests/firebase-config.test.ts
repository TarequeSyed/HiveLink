import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findConfigFile } from "@hivelink/local-daemon";

describe("public Firebase config lookup", () => {
  it("is found from the repository layout and from a copied node_modules layout", () => {
    const root = mkdtempSync(join(tmpdir(), "hivelink-cfg-"));
    mkdirSync(join(root, "config"));
    writeFileSync(join(root, "config", "firebase.public.json"), "{}");
    const repoLayout = join(root, "packages", "local-daemon", "dist");
    const zipLayout = join(root, "node_modules", "@hivelink", "local-daemon", "dist");
    mkdirSync(repoLayout, { recursive: true });
    mkdirSync(zipLayout, { recursive: true });
    expect(findConfigFile(repoLayout)).toBe(join(root, "config", "firebase.public.json"));
    expect(findConfigFile(zipLayout)).toBe(join(root, "config", "firebase.public.json"));
    expect(findConfigFile(mkdtempSync(join(tmpdir(), "hivelink-nocfg-")))).toBeUndefined();
  });
});
