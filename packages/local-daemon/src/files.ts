import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** Per-user HiveLink directory. Override with HIVELINK_HOME (used for tests and multiple identities). */
export function hivelinkHome(env: NodeJS.ProcessEnv = process.env): string {
  return env["HIVELINK_HOME"] ?? join(homedir(), ".hivelink");
}

export const homeFiles = (home: string) => ({
  credentials: join(home, "credentials.json"),
  daemon: join(home, "daemon.json"),
  state: join(home, "daemon-state.json"),
  log: join(home, "daemon.log"),
  config: join(home, "config.json"),
});

/**
 * Atomic JSON write: write a temp file in the same directory, then rename.
 * Secret files get mode 0600. On Windows, POSIX modes are not enforced; the file
 * relies on the user-profile directory ACL instead (documented limitation).
 */
export function writeJsonAtomic(path: string, value: unknown, secret = false): void {
  mkdirSync(dirname(path), { recursive: true, ...(secret ? { mode: 0o700 } : {}) });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: secret ? 0o600 : 0o644 });
  renameSync(tmp, path);
  if (secret) {
    try {
      chmodSync(path, 0o600);
    } catch {
      /* not supported on this platform */
    }
  }
}

/** Atomic text write (temp file in the same directory, then rename). */
export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode: 0o644 });
  renameSync(tmp, path);
}

export function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}
