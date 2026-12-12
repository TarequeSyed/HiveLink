#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { HiveLinkError, joinLink, parseJoinLink, PROJECT_CONFIG_FILE, type ProjectConfig } from "@hivelink/protocol";
import {
  CredentialStore,
  Daemon,
  createHostAccount,
  fetchServerConfig,
  verifySameServer,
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
import { startTunnel, type Tunnel, type TunnelKind } from "./tunnel.js";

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
  .command("join <codeOrLink>")
  .description("Join a room with a join link (host mode) or an invite code, from your own clone of the same repository")
  .option("--server <url>", "HiveLink server URL (not needed with a join link)")
  .option("--name <displayName>", "your display name for teammates (host mode; default: your OS user name)")
  .option("--allow-repo-mismatch", "join even though this clone's origin differs from the room's repository (forks)")
  .option("--force", "replace an existing hivelink.config.json that points at a different room")
  .action((link: string, o: { server?: string; name?: string; allowRepoMismatch?: boolean; force?: boolean }) =>
    run(async () => {
      const parsed = parseJoinLink(link);
      const code = parsed.code;
      const { root, repo } = await repoContext(process.cwd());
      const existing = findProjectConfig(root);
      const server = normalizeServerUrl(parsed.serverUrl ?? resolveServer(o.server, existing?.config));
      const cfg = await fetchServerConfig(server);
      if (cfg.authMode === "local") {
        const prof = creds.profile(server);
        if (prof && (prof.kind !== "local" || prof.serverId !== cfg.serverId)) {
          throw new HiveLinkError("CONFLICT", `A different HiveLink server previously answered at ${server}. Run: hivelink logout --server ${server}, then join again.`);
        }
        if (!prof) {
          // Same host server at a new address (for example a new tunnel URL)? Move credentials instead of creating a second account.
          const moved = Object.entries(creds.read().profiles).find(([, p]) => p.kind === "local" && p.serverId === cfg.serverId);
          if (moved) {
            creds.rebind(moved[0], server);
            out(`Recognized the same host server at a new address; moved this machine's credentials to ${server}.`);
          } else {
            const p = await createHostAccount(server, code, o.name ?? userInfo().username, creds);
            out(`Created your account on the host's server as ${p.displayName}.`);
          }
        }
      }
      const api = new UserApi(server, creds);
      if (!repo) out("warning: no Git 'origin' remote found here; joining will be refused unless --allow-repo-mismatch is given.");
      const res = await api.join({ code, ...(repo ? { repo } : {}), allowRepoMismatch: Boolean(o.allowRepoMismatch) });
      if (existing && existing.root === root && existing.config.roomId !== res.roomId && !o.force) {
        throw new HiveLinkError("CONFLICT", `hivelink.config.json here points at room ${existing.config.roomId}, but the invite is for ${res.roomId}. You are now a member; re-run with --force to relink this clone.`);
      }
      if (!existing || existing.root !== root || existing.config.roomId !== res.roomId || normalizeServerUrl(existing.config.serverUrl) !== server) {
        writeProjectConfig(root, { format_version: 1, serverUrl: server, roomId: res.roomId, project: res.roomName });
      }
      const ignored = ensureGitignored(root);
      // In host mode the server address is per machine (and tunnel URLs change), so the config must not be committed.
      if (cfg.authMode === "local") ensureGitignored(root, PROJECT_CONFIG_FILE);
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
  .option("--server <urlOrLink>", "new address of a host-mode server (for example the host's new tunnel link)")
  .action((o: { server?: string }) =>
    run(async () => {
      const { root, config } = requireProject();
      let server = normalizeServerUrl(config.serverUrl);
      if (o.server) {
        const next = normalizeServerUrl(parseJoinLink(o.server).serverUrl ?? o.server);
        if (next !== server) {
          const prof = creds.profile(server);
          if (prof?.kind !== "local") throw new HiveLinkError("INVALID_INPUT", "--server can only move a host-mode server to a new address.");
          await verifySameServer(next, prof.serverId);
          creds.rebind(server, next);
          writeProjectConfig(root, { ...config, serverUrl: next });
          out(`Verified the same host server (id ${prof.serverId}); now using ${next}.`);
          server = next;
        }
      }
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

program
  .command("host")
  .description("Host mode: run the HiveLink server on this laptop for your team and print a join link")
  .option("--room <name>", "room/project name (required the first time)")
  .option("--name <displayName>", "your display name for teammates (default: your OS user name)")
  .option("--port <n>", "local server port (loopback only)", "4777")
  .option("--tunnel <kind>", "explicitly open a public HTTPS tunnel: cloudflare | ngrok")
  .option("--public-url <url>", "a public HTTPS URL that already forwards to this server (your own tunnel or domain)")
  .option("--ttl <minutes>", "invite lifetime in minutes", "240")
  .option("--max-uses <n>", "invite uses", "10")
  .option("--no-repo", "host a room that is not tied to a Git repository")
  .action((o: { room?: string; name?: string; port: string; tunnel?: string; publicUrl?: string; ttl: string; maxUses: string; repo: boolean }) =>
    run(async () => {
      const port = Number(o.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HiveLinkError("INVALID_INPUT", "--port must be a valid port");
      if (o.tunnel && o.tunnel !== "cloudflare" && o.tunnel !== "ngrok") throw new HiveLinkError("INVALID_INPUT", "--tunnel must be cloudflare or ngrok");
      if (o.tunnel && o.publicUrl) throw new HiveLinkError("INVALID_INPUT", "Use either --tunnel or --public-url, not both");
      const { root, repo } = await repoContext(process.cwd());
      if (o.repo && !repo) throw new HiveLinkError("INVALID_INPUT", "No Git 'origin' remote found. Run inside a clone with an origin remote, or pass --no-repo.");
      const localUrl = `http://127.0.0.1:${port}`;
      const existing = findProjectConfig(root);
      if (existing && existing.root === root && normalizeServerUrl(existing.config.serverUrl) !== localUrl) {
        throw new HiveLinkError("CONFLICT", `This clone is already linked to the server at ${existing.config.serverUrl}. Host from a clone that is not joined to another server.`);
      }
      const reuse = existing && existing.root === root;
      if (!reuse && !o.room) throw new HiveLinkError("INVALID_INPUT", "First run: pass --room <name>.");

      const { FileStore, LocalAccountVerifier, buildServer } = await import("@hivelink/server");
      const dataDir = join(home, "host");
      const store = new FileStore(dataDir);
      const accounts = new LocalAccountVerifier(dataDir);
      const logStream = createWriteStream(join(dataDir, "server.log"), { flags: "a", mode: 0o600 });
      const app = await buildServer({ identity: accounts, accounts, store, trustProxy: ["127.0.0.1", "::1"], logger: true, logStream });
      try {
        await app.listen({ host: "127.0.0.1", port });
      } catch (e) {
        await store.close();
        throw new HiveLinkError("CONFLICT", `Cannot listen on 127.0.0.1:${port} (${e instanceof Error ? e.message : "error"}). Use --port.`);
      }

      const name = o.name ?? userInfo().username;
      const prof = creds.profile(localUrl);
      if (prof?.kind !== "local" || prof.serverId !== accounts.serverId) {
        const a = accounts.createAccount(name);
        creds.setProfile(localUrl, { kind: "local", uid: a.uid, displayName: name, accountToken: a.token, serverId: accounts.serverId });
      }
      const api = new UserApi(localUrl, creds);
      let roomId: string;
      let roomName: string;
      if (reuse) {
        const r = await api.room(existing.config.roomId).catch(() => {
          throw new HiveLinkError("NOT_FOUND", `Room ${existing.config.roomId} is not on this laptop's host server (data in ${dataDir}).`);
        });
        roomId = r.roomId;
        roomName = r.name;
      } else {
        const r = await api.createRoom({ requestId: randomUUID(), name: o.room ?? "HiveLink room", ...(o.repo && repo ? { repo } : {}) });
        roomId = r.roomId;
        roomName = r.name;
        writeProjectConfig(root, { format_version: 1, serverUrl: localUrl, roomId, project: roomName });
      }
      ensureGitignored(root);
      ensureGitignored(root, PROJECT_CONFIG_FILE);
      const cred = creds.session(localUrl, roomId);
      if (!cred || cred.revoked) await newSession(api, roomId, roomName, root);
      await ensureDaemon(home, CLI_ENTRY);
      await waitOnline(localUrl, roomId);

      let publicUrl = o.publicUrl ? normalizeServerUrl(o.publicUrl) : undefined;
      let tunnel: Tunnel | undefined;
      if (o.tunnel) {
        out(`Opening a ${o.tunnel} tunnel (you asked for it with --tunnel)...`);
        tunnel = await startTunnel(o.tunnel as TunnelKind, port);
        publicUrl = tunnel.url;
      }
      const inv = await api.createInvite(roomId, { ttlMinutes: Number(o.ttl), maxUses: Number(o.maxUses) });
      out("");
      out(`Hosting:     ${roomName} (${roomId})`);
      out(`Repository:  ${repo?.remote ?? "(none)"}`);
      out(`Server:      ${localUrl} (this laptop only; data in ${dataDir})`);
      if (publicUrl) {
        let reachable = false;
        for (let i = 0; i < 20 && !reachable; i++) {
          reachable = await fetch(`${publicUrl}/healthz`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok).catch(() => false);
          if (!reachable) await new Promise((r) => setTimeout(r, 1500));
        }
        out(`Public URL:  ${publicUrl} (${reachable ? "reachable" : "NOT reachable yet; check the tunnel"})`);
        out("");
        out("Send your teammates this command (the code expires " + inv.expiresAt + ", up to " + inv.maxUses + " uses):");
        out(`  hivelink join "${joinLink(publicUrl, inv.code)}" --name <their name>`);
      } else {
        out("Public URL:  none. Only this laptop can connect. Re-run with --tunnel cloudflare or --tunnel ngrok to let teammates in.");
        out(`Join link (this laptop only): ${joinLink(localUrl, inv.code)}`);
      }
      out("");
      out(`Your connection: ${await connectionLine(localUrl, roomId)}`);
      out("Keep this window open and the laptop awake. Ctrl+C stops the server" + (tunnel ? " and the tunnel" : "") + "; room data stays on this laptop.");
      await new Promise<void>((resolveStop) => {
        const stop = () => {
          tunnel?.stop();
          void app
            .close()
            .then(() => store.close())
            .then(() => resolveStop());
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        tunnel?.child.on("exit", () => out("warning: the tunnel stopped; teammates cannot reach you until you restart hivelink host."));
      });
      out("Host server stopped.");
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
