#!/usr/bin/env node
import { loadServerConfig, startServer } from "./main.js";

try {
  const cfg = loadServerConfig();
  const { app, url } = await startServer(cfg);
  process.stdout.write(
    `HiveLink coordination server on ${url} (${cfg.authEmulatorUrl ? "Firebase emulator" : "Firebase"} project ${cfg.projectId})\n`,
  );
  const stop = () => {
    void app.close().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  process.stderr.write(`hivelink-server: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
