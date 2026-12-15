// Builds the publishable `hivelink` npm package into release/hivelink and packs it into release/hivelink-<version>.tgz.
// Run `npm run build` first (npm run pack:release does both). This script never publishes.
//
// Layout of the package (mirrors the repository, so every path lookup works unchanged):
//   bin/hivelink.js                       entry point -> @hivelink/cli
//   node_modules/@hivelink/<pkg>/dist     the compiled workspace packages, shipped as bundled dependencies
//   apps/dashboard/out                    the built dashboard (found by walking up)
//   config/firebase.public.json           public Firebase web config (found by walking up)
//   integrations/antigravity/plugin       the Antigravity plugin (found by walking up)
// Third-party dependencies are normal dependencies, installed by npm.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "0.1.1";
const out = join(root, "release", "hivelink");
const WORKSPACES = ["packages/protocol", "packages/checker", "packages/local-daemon", "packages/mcp-server", "apps/server", "apps/cli"];

const fail = (m) => {
  console.error(`pack: ${m}`);
  process.exit(1);
};
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

for (const w of WORKSPACES) if (!existsSync(join(root, w, "dist"))) fail(`${w}/dist is missing. Run npm run build first.`);
if (!existsSync(join(root, "apps/dashboard/out/index.html"))) fail("apps/dashboard/out is missing. Run npm run build first.");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const external = {};
const bundled = [];
for (const w of WORKSPACES) {
  const pkg = readJson(join(root, w, "package.json"));
  for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
    if (name.startsWith("@hivelink/")) continue;
    if (external[name] && external[name] !== range) console.warn(`pack: ${name} has ranges ${external[name]} and ${range}; using ${range}`);
    external[name] = range;
  }
  const dest = join(out, "node_modules", pkg.name);
  // Only compiled JavaScript: no sources, maps or type declarations.
  cpSync(join(root, w, "dist"), join(dest, "dist"), { recursive: true, filter: (src) => statSync(src).isDirectory() || (src.endsWith(".js") && !src.endsWith(".test.js")) });
  const exportsField = pkg.name === "@hivelink/cli" ? { ".": "./dist/index.js", "./bin": "./dist/bin.js" } : Object.fromEntries(Object.entries(pkg.exports).map(([k, v]) => [k, typeof v === "string" ? v : v.default]));
  // Dependencies are declared once, on the top-level package.
  writeFileSync(join(dest, "package.json"), JSON.stringify({ name: pkg.name, version: VERSION, type: "module", main: "dist/index.js", exports: exportsField, license: "Apache-2.0" }, null, 2) + "\n");
  bundled.push(pkg.name);
}

cpSync(join(root, "apps/dashboard/out"), join(out, "apps/dashboard/out"), { recursive: true });
cpSync(join(root, "config/firebase.public.json"), join(out, "config/firebase.public.json"));
cpSync(join(root, "integrations/antigravity/plugin"), join(out, "integrations/antigravity/plugin"), { recursive: true });
for (const f of ["LICENSE", "NOTICE"]) cpSync(join(root, f), join(out, f));
cpSync(join(root, "scripts/package-readme.md"), join(out, "README.md"));
mkdirSync(join(out, "bin"));
writeFileSync(join(out, "bin", "hivelink.js"), `#!/usr/bin/env node\nimport "@hivelink/cli/bin";\n`);

// Bundled packages must also be listed as dependencies; npm then installs them from the bundle, never the registry.
for (const name of bundled) external[name] = VERSION;
const sorted = Object.fromEntries(Object.entries(external).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(
    {
      name: "hivelink",
      version: VERSION,
      description: "Many agents. One shared mind. Connects teammates' AI coding agents (Antigravity) with shared memory, contracts, tasks, contract checks and branch integration.",
      license: "Apache-2.0",
      type: "module",
      bin: { hivelink: "bin/hivelink.js" },
      engines: { node: ">=22" },
      os: ["win32", "darwin", "linux"],
      keywords: ["ai", "agents", "antigravity", "mcp", "coordination", "contracts", "monorepo", "collaboration"],
      files: ["bin", "apps", "config", "integrations", "LICENSE", "NOTICE", "README.md"],
      dependencies: sorted,
      bundleDependencies: bundled,
    },
    null,
    2,
  ) + "\n",
);

// Safety: the package must not contain credentials, local state or source maps.
const bad = [];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    const rel = relative(out, p);
    if (statSync(p).isDirectory()) walk(p);
    else if (/credentials\.json$|daemon\.json$|server-key\.pem$|\.map$|\.env$/.test(n) || /\.hivelink[\\/]/.test(rel)) bad.push(rel);
    else if (/\.(js|json|md|mjs|html|txt)$/.test(n) && /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bhl_[A-Za-z0-9_-]{20,}/.test(readFileSync(p, "utf8"))) bad.push(`${rel} (secret-like content)`);
  }
};
walk(out);
if (bad.length) fail(`refusing to pack, unexpected files:\n  ${bad.join("\n  ")}`);

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const tgz = execFileSync(npm, ["pack", "--pack-destination", ".."], { cwd: out, encoding: "utf8", shell: process.platform === "win32" }).trim().split(/\r?\n/).pop();
const file = join(root, "release", tgz);
console.log(`Packed ${relative(root, file)} (${(statSync(file).size / 1024 / 1024).toFixed(2)} MB). Not published.`);
