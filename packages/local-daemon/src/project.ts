import { execFile } from "node:child_process";
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  normalizeRemote,
  PROJECT_CONFIG_FILE,
  ProjectConfigSchema,
  type ProjectConfig,
  type RepoIdentity,
} from "@hivelink/protocol";
import { readJson, writeJsonAtomic } from "./files.js";

const exec = promisify(execFile);

/** Walks up from `start` to find hivelink.config.json. */
export function findProjectConfig(start: string): { root: string; config: ProjectConfig } | undefined {
  let dir = resolve(start);
  for (;;) {
    const file = join(dir, PROJECT_CONFIG_FILE);
    if (existsSync(file)) {
      const parsed = ProjectConfigSchema.safeParse(readJson(file));
      return parsed.success ? { root: dir, config: parsed.data } : undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function writeProjectConfig(root: string, config: ProjectConfig): string {
  const file = join(root, PROJECT_CONFIG_FILE);
  writeJsonAtomic(file, ProjectConfigSchema.parse(config));
  return file;
}

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await exec("git", args, { cwd, timeout: 10_000, windowsHide: true });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function gitTopLevel(cwd: string): Promise<string | undefined> {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return top ? resolve(top) : undefined;
}

/**
 * Repository identity of the working tree: normalized `origin` remote (credentials
 * stripped), current branch and HEAD commit where available.
 */
export async function detectRepo(cwd: string): Promise<RepoIdentity | undefined> {
  const remoteRaw = await git(cwd, ["remote", "get-url", "origin"]);
  const remote = remoteRaw ? normalizeRemote(remoteRaw) : undefined;
  if (!remote) return undefined;
  const branch = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const commit = await git(cwd, ["rev-parse", "HEAD"]);
  return {
    remote,
    ...(branch && branch !== "HEAD" ? { branch } : {}),
    ...(commit && /^[0-9a-f]{7,64}$/.test(commit) ? { commit } : {}),
  };
}

/** Ensures `.hivelink/` (local cache and private metadata) is gitignored. Returns true if it changed the file. */
export function ensureGitignored(root: string, entry = ".hivelink/"): boolean {
  const file = join(root, ".gitignore");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split(/\r?\n/).some((l) => l.trim() === entry || l.trim() === entry.replace(/\/$/, ""))) return false;
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}# HiveLink local cache (never commit)\n${entry}\n`);
  return true;
}
