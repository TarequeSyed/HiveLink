#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { HiveLinkError, type ProjectConfig } from "@hivelink/protocol";
import {
  CredentialStore,
  Daemon,
  UserApi,
  daemonStatus,
  detectRepo,
  emulatorGoogleSignIn,
  ensureDaemon,
  ensureGitignored,
  findProjectConfig,
  gitTopLevel,
  hivelinkHome,
  homeFiles,
  normalizeServerUrl,
  readJson,
  reloadDaemon,
  stopDaemon,
  writeJsonAtomic,
  writeProjectConfig,
} from "@hivelink/local-daemon";
import { setupAntigravity } from "./setup.js";

const CLI_ENTRY = fileURLToPath(import.meta.url);
const home = hivelinkHome();
const creds = new CredentialStore(home);
const out = (s = ""): void => void process.stdout.write(s + "\n");

function defaultServer(): string | undefined {
  const c = readJson(homeFiles(home).config) as { defaultServer?: unknown } | undefined;
  return typeof c?.defaultServer === "string" ? c.defaultServer : undefined;
}

/** --server, then HIVELINK_SERVER_URL, then the project's config, then the last login. */
function resolveServer(flag: string | undefined, project?: ProjectConfig): string {
  const s = flag ?? process.env["HIVELINK_SERVER_URL"] ?? project?.serverUrl ?? defaultServer();
  if (!s) throw new HiveLinkError("INVALID_INPUT", "No HiveLink server configured. Pass --server <url> or set HIVELINK_SERVER_URL.");
  return normalizeServerUrl(s);
}

function requireProject(): { root: string; config: ProjectConfig } {
  const p = findProjectConfig(process.cwd());
  if (!p) throw new HiveLinkError("NOT_FOUND", "Not inside a HiveLink project (no hivelink.config.json). Run: hivelink create or hivelink join");
  return p;
}

async function run(fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof HiveLinkError) process.stderr.write(`hivelink: ${err.code}: ${err.message}\n`);
    else process.stderr.write(`hivelink: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

async function newSession(api: UserApi, roomId: string, roomName: string, root: string) {
  const label = `${hostname()} / ${basename(root)}`.slice(0, 120);
  const s = await api.createSession(roomId, label, "antigravity");
  creds.setSession({ serverUrl: api.serverUrl, roomId, roomName, sessionId: s.sessionId, token: s.token, expiresAt: s.expiresAt, revoked: false });
  return s.sessionId;
}

async function repoContext(cwd: string) {
  const root = (await gitTopLevel(cwd)) ?? resolve(cwd);
  const repo = await detectRepo(root);
  return { root, repo };
}

async function connectionLine(serverUrl: string, roomId: string) {
  const st = await daemonStatus(home).catch(() => ({ running: false as const }));
  if (!st.running) return "daemon not running (run: hivelink daemon start)";
  const b = st.bindings.find((x) => x.roomId === roomId && normalizeServerUrl(x.serverUrl) === serverUrl);
  if (!b) return `daemon running (pid ${st.pid}), room not connected`;
  return `${b.state}${b.revision !== null ? `, revision ${b.revision}` : ""}${b.lastError ? ` (${b.lastError})` : ""}`;
}

async function waitOnline(serverUrl: string, roomId: string, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const st = await daemonStatus(home).catch(() => ({ running: false as const }));
    if (st.running && st.bindings.some((b) => b.roomId === roomId && normalizeServerUrl(b.serverUrl) === serverUrl && b.state === "online")) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

const program = new Command();
program.name("hivelink").description("HiveLink: Many agents. One shared mind.").version("0.0.0");

program
  .command("login")
  .description("Sign in to a HiveLink server (development: Firebase Auth emulator with a test Google account)")
  .option("--server <url>", "HiveLink server URL")
  .requiredOption("--email <email>", "email of the emulator test account")
  .option("--name <displayName>", "display name shown to teammates")
  .action((o: { server?: string; email: string; name?: string }) =>
    run(async () => {
      const server = resolveServer(o.server);
      const p = await emulatorGoogleSignIn(server, o.email, o.name ?? o.email.split("@")[0] ?? o.email, creds);
      writeJsonAtomic(homeFiles(home).config, { defaultServer: server });
      out(`Signed in to ${server} as ${p.displayName} <${p.email ?? ""}> (uid ${p.uid}).`);
      out("Credentials are stored in your HiveLink home directory, never in the repository.");
    }),
  );

program
  .command("logout")
  .description("Revoke this machine's agent sessions on the server and delete local credentials")
  .option("--server <url>", "HiveLink server URL")
  .action((o: { server?: string }) =>
    run(async () => {
      const server = resolveServer(o.server, findProjectConfig(process.cwd())?.config);
      const api = new UserApi(server, creds);
      let revoked = 0;
      for (const s of creds.sessions().filter((x) => normalizeServerUrl(x.serverUrl) === server && !x.revoked)) {
        try {
          await api.revokeSession(s.roomId, s.sessionId);
          revoked++;
        } catch (e) {
          out(`warning: could not revoke session ${s.sessionId} on the server (${e instanceof Error ? e.message : "error"}); it will expire.`);
        }
      }
      creds.removeProfile(server);
      await reloadDaemon(home);
      out(`Signed out of ${server}. Revoked ${revoked} agent session(s) and removed local credentials.`);
    }),
  );

program
  .command("create")
  .description("Create a room for the current repository and print an invite code (you become the leader)")
  .requiredOption("--name <name>", "project/room name")
  .option("--server <url>", "HiveLink server URL")
  .option("--ttl <minutes>", "invite lifetime in minutes", "60")
  .option("--max-uses <n>", "invite uses", "10")
  .option("--no-repo", "create a room not tied to a Git repository")
  .action((o: { name: string; server?: string; ttl: string; maxUses: string; repo: boolean }) =>
    run(async () => {
      const { root, repo } = await repoContext(process.cwd());
      const existing = findProjectConfig(root);
      if (existing && existing.root === root) {
        throw new HiveLinkError("CONFLICT", `This repository is already linked to room ${existing.config.roomId}. Use hivelink status.`);
      }
      if (o.repo && !repo) throw new HiveLinkError("INVALID_INPUT", "No Git 'origin' remote found. Run inside a clone with an origin remote, or pass --no-repo.");
      const server = resolveServer(o.server);
      const api = new UserApi(server, creds);
      const room = await api.createRoom({ requestId: randomUUID(), name: o.name, ...(o.repo && repo ? { repo } : {}) });
      const invite = await api.createInvite(room.roomId, { ttlMinutes: Number(o.ttl), maxUses: Number(o.maxUses) });
      const cfgFile = writeProjectConfig(root, { format_version: 1, serverUrl: server, roomId: room.roomId, project: room.name });
      const ignored = ensureGitignored(root);
      await newSession(api, room.roomId, room.name, root);
      await ensureDaemon(home, CLI_ENTRY);
      await waitOnline(server, room.roomId);
      out(`Room:        ${room.name} (${room.roomId})`);
      out(`Repository:  ${room.repo?.remote ?? "(none)"}`);
      out(`Invite code: ${invite.code}   expires ${invite.expiresAt}, up to ${invite.maxUses} uses`);
      out(`Connection:  ${await connectionLine(server, room.roomId)}`);
      out(`Dashboard:   not available yet (Phase 3)`);
      out(`Wrote ${cfgFile} (no secrets; commit it so teammates' clones point at this room).`);
      if (ignored) out(`Added .hivelink/ to ${resolve(root, ".gitignore")}.`);
      out(`Teammates run: hivelink login --server ${server} --email <their email>, then hivelink join ${invite.code}`);
    }),
  );

program
  .command("join <code>")
  .description("Join a room with an invite code, from your own clone of the same repository")
  .option("--server <url>", "HiveLink server URL")
  .option("--allow-repo-mismatch", "join even though this clone's origin differs from the room's repository (forks)")
  .option("--force", "replace an existing hivelink.config.json that points at a different room")
  .action((code: string, o: { server?: string; allowRepoMismatch?: boolean; force?: boolean }) =>
    run(async () => {
      const { root, repo } = await repoContext(process.cwd());
      const existing = findProjectConfig(root);
      const server = resolveServer(o.server, existing?.config);
      const api = new UserApi(server, creds);
      if (!repo) out("warning: no Git 'origin' remote found here; joining will be refused unless --allow-repo-mismatch is given.");
      const res = await api.join({ code, ...(repo ? { repo } : {}), allowRepoMismatch: Boolean(o.allowRepoMismatch) });
      if (existing && existing.root === root && existing.config.roomId !== res.roomId && !o.force) {
        throw new HiveLinkError("CONFLICT", `hivelink.config.json here points at room ${existing.config.roomId}, but the invite is for ${res.roomId}. You are now a member; re-run with --force to relink this clone.`);
      }
      if (!existing || existing.root !== root || existing.config.roomId !== res.roomId) {
        writeProjectConfig(root, { format_version: 1, serverUrl: server, roomId: res.roomId, project: res.roomName });
      }
      const ignored = ensureGitignored(root);
      const cred = creds.session(server, res.roomId);
      if (!cred || cred.revoked) await newSession(api, res.roomId, res.roomName, root);
      await ensureDaemon(home, CLI_ENTRY);
      await waitOnline(server, res.roomId);
      out(`Joined ${res.roomName} (${res.roomId}) as ${res.role}${res.alreadyMember ? " (already a member)" : ""}.`);
      if (res.repoCheck === "mismatch_allowed") out("warning: this clone's repository differs from the room's; joined because of --allow-repo-mismatch (recorded in the audit log).");
      out(`Connection: ${await connectionLine(server, res.roomId)}`);
      if (ignored) out(`Added .hivelink/ to ${resolve(root, ".gitignore")}.`);
    }),
  );

program
  .command("status")
  .description("Show the room, members, agent sessions with presence, and this machine's connection")
  .option("--json", "machine-readable output")
  .action((o: { json?: boolean }) =>
    run(async () => {
      const { config } = requireProject();
      const server = normalizeServerUrl(config.serverUrl);
      const room = await new UserApi(server, creds).room(config.roomId);
      const mine = creds.session(server, config.roomId);
      const conn = await connectionLine(server, config.roomId);
      if (o.json) {
        out(JSON.stringify({ room, thisMachine: { sessionId: mine?.sessionId ?? null, revoked: mine?.revoked ?? false, connection: conn } }, null, 2));
        return;
      }
      out(`Project:    ${room.name} (${room.roomId})   revision ${room.revision}`);
      out(`Repository: ${room.repo?.remote ?? "(none)"}`);
      out(`Server:     ${server}`);
      out(`You:        ${room.you.uid} (${room.you.role})`);
      out(`This machine: session ${mine?.sessionId ?? "none"}${mine?.revoked ? " (REVOKED: run hivelink reconnect)" : ""}; ${conn}`);
      out(`Members (${room.members.length}):`);
      for (const m of room.members) out(`  - ${m.displayName} [${m.role}] ${m.uid}`);
      out(`Agent sessions (${room.sessions.length}):`);
      for (const s of room.sessions) {
        const owner = room.members.find((m) => m.uid === s.memberUid)?.displayName ?? s.memberUid;
        out(`  - ${s.sessionId} ${owner} / ${s.label} / ${s.presence}${s.lastSeen ? ` (last seen ${s.lastSeen})` : ""}${s.reportedStatus ? ` / "${s.reportedStatus}"` : ""}${s.sessionId === mine?.sessionId ? " <- this machine" : ""}`);
      }
    }),
  );

program
  .command("reconnect")
  .description("Restore this machine's connection; creates a new agent session if the old one was revoked or lost")
  .action(() =>
    run(async () => {
      const { root, config } = requireProject();
      const server = normalizeServerUrl(config.serverUrl);
      const cred = creds.session(server, config.roomId);
      if (!cred || cred.revoked) {
        const id = await newSession(new UserApi(server, creds), config.roomId, config.project, root);
        out(`Created agent session ${id}.`);
      }
      await ensureDaemon(home, CLI_ENTRY);
      await waitOnline(server, config.roomId);
      out(`Connection: ${await connectionLine(server, config.roomId)}`);
    }),
  );

program
  .command("leave")
  .description("Leave this project's room (revokes your agent sessions in it)")
  .action(() =>
    run(async () => {
      const { config } = requireProject();
      const server = normalizeServerUrl(config.serverUrl);
      await new UserApi(server, creds).leave(config.roomId);
      creds.removeSession(server, config.roomId);
      await reloadDaemon(home);
      out(`Left ${config.project}. hivelink.config.json is shared project configuration and was left in place.`);
    }),
  );

const invite = program.command("invite").description("Manage invite codes (leader only)");
invite
  .command("create", { isDefault: true })
  .option("--ttl <minutes>", "lifetime in minutes", "60")
  .option("--max-uses <n>", "uses", "10")
  .action((o: { ttl: string; maxUses: string }) =>
    run(async () => {
      const { config } = requireProject();
      const inv = await new UserApi(config.serverUrl, creds).createInvite(config.roomId, { ttlMinutes: Number(o.ttl), maxUses: Number(o.maxUses) });
      out(`Invite code: ${inv.code}   id ${inv.inviteId}, expires ${inv.expiresAt}, up to ${inv.maxUses} uses`);
    }),
  );
invite.command("list").action(() =>
  run(async () => {
    const { config } = requireProject();
    for (const i of await new UserApi(config.serverUrl, creds).listInvites(config.roomId)) {
      out(`${i.inviteId}  uses ${i.uses}/${i.maxUses}  expires ${i.expiresAt}${i.revoked ? "  REVOKED" : ""}`);
    }
  }),
);
invite.command("revoke <inviteId>").action((id: string) =>
  run(async () => {
    const { config } = requireProject();
    await new UserApi(config.serverUrl, creds).revokeInvite(config.roomId, id);
    out(`Revoked invite ${id}.`);
  }),
);

program
  .command("revoke-session <sessionId>")
  .description("Revoke an agent session (your own, or any session if you are the leader)")
  .action((id: string) =>
    run(async () => {
      const { config } = requireProject();
      await new UserApi(config.serverUrl, creds).revokeSession(config.roomId, id);
      out(`Revoked session ${id}.`);
    }),
  );

program
  .command("remove-member <uid>")
  .description("Remove a member from the room and revoke their sessions (leader only)")
  .action((uid: string) =>
    run(async () => {
      const { config } = requireProject();
      await new UserApi(config.serverUrl, creds).removeMember(config.roomId, uid);
      out(`Removed member ${uid}.`);
    }),
  );

const daemon = program.command("daemon").description("Manage the local HiveLink daemon");
daemon.command("start").action(() =>
  run(async () => {
    const info = await ensureDaemon(home, CLI_ENTRY);
    out(`Daemon running (pid ${info.pid}) on 127.0.0.1:${info.port}.`);
  }),
);
daemon.command("stop").action(() =>
  run(async () => {
    const stopped = await stopDaemon(home);
    out(stopped ? "Daemon stopped." : "Daemon was not running.");
  }),
);
daemon.command("status").action(() =>
  run(async () => {
    const st = await daemonStatus(home);
    if (!st.running) return out("Daemon not running.");
    out(`Daemon running (pid ${st.pid}) on 127.0.0.1:${st.port}.`);
    for (const b of st.bindings) out(`  - ${b.roomName} (${b.roomId}) session ${b.sessionId}: ${b.state}, revision ${b.revision ?? "?"}${b.lastError ? `, ${b.lastError}` : ""}`);
  }),
);
daemon
  .command("run")
  .description("Run the daemon in the foreground (used by daemon start)")
  .option("--port <n>", "local port (0 = any free port)", "4781")
  .action((o: { port: string }) =>
    run(async () => {
      if (await daemonStatus(home).then((s) => s.running)) throw new HiveLinkError("CONFLICT", "A daemon is already running for this HiveLink home.");
      const d = new Daemon({ home, port: Number(o.port), log: true });
      const info = await d.start();
      out(`HiveLink daemon on 127.0.0.1:${info.port} (pid ${info.pid})`);
      const stop = () => void d.stop();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      await d.stopped;
    }),
  );

program
  .command("setup <client>")
  .description("Configure a coding agent client. Supported: antigravity")
  .option("--remove", "remove the HiveLink MCP entry and plugin")
  .option("--no-plugin", "only edit mcp_config.json; do not install the plugin")
  .option("--config-dir <dir>", "Antigravity config directory (default ~/.gemini/config)")
  .action((client: string, o: { remove?: boolean; plugin: boolean; configDir?: string }) =>
    run(() => {
      if (client !== "antigravity") throw new HiveLinkError("INVALID_INPUT", `Unsupported client: ${client}`);
      const r = setupAntigravity({ remove: Boolean(o.remove), plugin: o.plugin, ...(o.configDir ? { configDir: o.configDir } : {}) });
      out(`${r.changed ? (o.remove ? "Removed" : "Added") : "No change to"} MCP server "hivelink" in ${r.mcpConfig}.`);
      if (r.backup) out(`Backup of the previous file: ${r.backup}`);
      out(`Plugin: ${r.plugin}.`);
      for (const n of r.notes) out(n);
      if (!o.remove) out("Undo with: hivelink setup antigravity --remove (or restore the backup file). Reload Antigravity windows to apply.");
    }),
  );

program
  .command("server")
  .description("Run the HiveLink coordination server (reads HIVELINK_FIREBASE_* and Firebase emulator variables)")
  .action(() =>
    run(async () => {
      const { loadServerConfig, startServer } = await import("@hivelink/server");
      const cfg = loadServerConfig();
      const { app, url } = await startServer(cfg);
      out(`HiveLink server on ${url} (${cfg.authEmulatorUrl ? "Firebase emulator" : "Firebase"} project ${cfg.projectId})`);
      await new Promise<void>((resolveStop) => {
        const stop = () => void app.close().then(() => resolveStop());
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
    }),
  );

await program.parseAsync(process.argv);
