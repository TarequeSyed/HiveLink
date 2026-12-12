#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { HiveLinkClient, HiveLinkError } from "@hivelink/protocol";
import {
  buildServer,
  DevTokenFileSchema,
  generateDevTokenFile,
  TokenRegistry,
  type DevTokenFile,
} from "@hivelink/server";

const program = new Command();
program
  .name("hivelink")
  .description("HiveLink: Many agents. One shared mind. (Phase 1 development CLI)")
  .version("0.0.0");

interface ConnOpts {
  server?: string;
  tokenFile?: string;
}

function clientFrom(opts: ConnOpts): HiveLinkClient {
  const serverUrl = opts.server ?? process.env["HIVELINK_SERVER_URL"];
  const tokenFile = opts.tokenFile ?? process.env["HIVELINK_TOKEN_FILE"];
  const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : process.env["HIVELINK_TOKEN"];
  if (!serverUrl || !token) {
    throw new HiveLinkError(
      "UNAUTHENTICATED",
      "Set --server/HIVELINK_SERVER_URL and --token-file/HIVELINK_TOKEN_FILE (or HIVELINK_TOKEN)",
    );
  }
  return new HiveLinkClient({ serverUrl, token });
}

function withConn(cmd: Command): Command {
  return cmd
    .option("--server <url>", "HiveLink server URL (or HIVELINK_SERVER_URL)")
    .option("--token-file <path>", "file containing the session token (or HIVELINK_TOKEN_FILE)");
}

async function run(fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof HiveLinkError) {
      process.stderr.write(`hivelink: ${err.code}: ${err.message}\n`);
    } else if (err instanceof Error) {
      process.stderr.write(`hivelink: ${err.message}\n`);
    }
    process.exitCode = 1;
  }
}

program
  .command("dev-server")
  .description("Start a local in-memory development server with generated dev credentials (not for production)")
  .option("--port <n>", "port", "4777")
  .option("--dir <path>", "directory for generated dev credentials", ".hivelink/dev")
  .action((opts: { port: string; dir: string }) =>
    run(async () => {
      const dir = resolve(opts.dir);
      const registryFile = join(dir, "tokens.json");
      let file: DevTokenFile;
      if (existsSync(registryFile)) {
        file = DevTokenFileSchema.parse(JSON.parse(readFileSync(registryFile, "utf8")));
      } else {
        file = generateDevTokenFile();
        mkdirSync(dir, { recursive: true });
        writeFileSync(registryFile, JSON.stringify(file, null, 2), { mode: 0o600 });
        for (const s of file.sessions) {
          writeFileSync(join(dir, `${s.sessionId}.token`), s.token, { mode: 0o600 });
        }
      }
      const app = await buildServer({ tokens: new TokenRegistry(file), logger: true });
      const port = Number(opts.port);
      await app.listen({ host: "127.0.0.1", port });
      process.stdout.write(
        `HiveLink dev server on http://127.0.0.1:${port}\n` +
          `Credentials directory: ${dir} (gitignored; contains secrets, do not share)\n` +
          `Sessions: ${file.sessions.map((s) => `${s.sessionId} (${s.roomId})`).join(", ")}\n`,
      );
    }),
  );

program
  .command("mcp-config")
  .description("Print an Antigravity mcp_config.json snippet for a dev session (references a token file, not the token)")
  .requiredOption("--session <id>", "session id, e.g. sess-ada-1")
  .option("--dir <path>", "dev credentials directory", ".hivelink/dev")
  .option("--server <url>", "server URL", "http://127.0.0.1:4777")
  .option("--adapter <path>", "path to built mcp-server bin.js", "packages/mcp-server/dist/bin.js")
  .action((opts: { session: string; dir: string; server: string; adapter: string }) =>
    run(() => {
      const tokenFile = resolve(opts.dir, `${opts.session}.token`);
      if (!existsSync(tokenFile)) throw new Error(`No token file for session ${opts.session} at ${tokenFile}`);
      const snippet = {
        mcpServers: {
          [`hivelink-${opts.session}`]: {
            command: "node",
            args: [resolve(opts.adapter)],
            env: { HIVELINK_SERVER_URL: opts.server, HIVELINK_TOKEN_FILE: tokenFile },
          },
        },
      };
      process.stdout.write(JSON.stringify(snippet, null, 2) + "\n");
    }),
  );

withConn(program.command("status").description("Show room, identity and revision")).action((opts: ConnOpts) =>
  run(async () => {
    process.stdout.write(JSON.stringify(await clientFrom(opts).status(), null, 2) + "\n");
  }),
);

withConn(program.command("send <body...>").description("Send a message to the room")).action(
  (body: string[], opts: ConnOpts) =>
    run(async () => {
      const res = await clientFrom(opts).post({ requestId: randomUUID(), kind: "message", body: body.join(" ") });
      process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    }),
);

withConn(program.command("decide <title> <body...>").description("Publish a decision to the room")).action(
  (title: string, body: string[], opts: ConnOpts) =>
    run(async () => {
      const res = await clientFrom(opts).post({
        requestId: randomUUID(),
        kind: "decision",
        title,
        body: body.join(" "),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    }),
);

withConn(program.command("read").description("Read room items"))
  .option("--since <revision>", "only items after this revision", "0")
  .option("--limit <n>", "page size", "50")
  .option("--kind <kind>", "message | decision")
  .action((opts: ConnOpts & { since: string; limit: string; kind?: "message" | "decision" }) =>
    run(async () => {
      const res = await clientFrom(opts).list({
        sinceRevision: Number(opts.since),
        limit: Number(opts.limit),
        ...(opts.kind ? { kind: opts.kind } : {}),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    }),
  );

await program.parseAsync(process.argv);
