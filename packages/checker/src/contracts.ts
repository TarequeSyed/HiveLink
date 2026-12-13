import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContractChange, PlanningView } from "@hivelink/protocol";

/** Committed snapshot of the approved contracts, so CI and offline checks are deterministic. */
export const LOCK_FILE = "hivelink.contracts.json";
/** Generated TypeScript types for the approved contracts (committed; agents import from it). */
export const TYPES_FILE = "hivelink.contracts.ts";

export interface ApprovedContract {
  id: string;
  name: string;
  kind: "http" | "type" | "enum" | "other";
  version: number;
  /** CON-001@2 */
  ref: string;
  spec: unknown;
  producers: string[];
  consumers: string[];
  /** What this version changed relative to the version it replaced (computed by the server). */
  changes: ContractChange[];
  breaking: boolean;
  baseVersion: number;
}

export interface ContractSet {
  source: { kind: "live" | "lock"; roomId: string; revision: number; fetchedAt: string };
  /** The current approved version of each contract that has one. */
  contracts: ApprovedContract[];
  /** Every version and its status, for stale and unapproved detection. */
  history: Record<string, { version: number; status: string }[]>;
}

export function fromPlanning(view: PlanningView, roomId: string, now = new Date()): ContractSet {
  const contracts: ApprovedContract[] = [];
  const history: ContractSet["history"] = {};
  for (const c of [...view.contracts].sort((a, b) => a.id.localeCompare(b.id))) {
    history[c.id] = c.versions.map((v) => ({ version: v.version, status: v.status }));
    const v = [...c.versions].reverse().find((x) => x.status === "approved");
    if (!v) continue;
    contracts.push({
      id: c.id,
      name: c.name,
      kind: c.kind,
      version: v.version,
      ref: `${c.id}@${v.version}`,
      spec: v.spec,
      producers: v.producers,
      consumers: v.consumers,
      changes: v.changes,
      breaking: v.breaking,
      baseVersion: v.baseVersion,
    });
  }
  return { source: { kind: "live", roomId, revision: view.revision, fetchedAt: now.toISOString() }, contracts, history };
}

interface LockFile {
  format_version: 1;
  generated_by: "hivelink contracts pull";
  roomId: string;
  revision: number;
  fetchedAt: string;
  contracts: ApprovedContract[];
  history: ContractSet["history"];
}

export function readLock(root: string): ContractSet | undefined {
  const p = join(root, LOCK_FILE);
  if (!existsSync(p)) return undefined;
  const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<LockFile>;
  if (raw.format_version !== 1 || !Array.isArray(raw.contracts)) throw new Error(`${LOCK_FILE} is not a HiveLink contracts lock (format_version 1).`);
  return {
    source: { kind: "lock", roomId: String(raw.roomId ?? ""), revision: Number(raw.revision ?? 0), fetchedAt: String(raw.fetchedAt ?? "") },
    contracts: raw.contracts,
    history: raw.history ?? {},
  };
}

export function lockText(set: ContractSet): string {
  const lock: LockFile = {
    format_version: 1,
    generated_by: "hivelink contracts pull",
    roomId: set.source.roomId,
    revision: set.source.revision,
    fetchedAt: set.source.fetchedAt,
    contracts: set.contracts,
    history: set.history,
  };
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** Atomic write (temp file, then rename). */
export function writeFileAtomic(path: string, text: string) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Same approved contracts (ids, versions and specs)? Revision and fetch time are ignored. */
export function sameContracts(a: ContractSet, b: ContractSet): boolean {
  const key = (s: ContractSet) => JSON.stringify(s.contracts.map((c) => [c.ref, c.spec, c.producers, c.consumers]));
  return key(a) === key(b);
}

export const parseRef = (ref: string) => {
  const m = /^(CON-\d{3,6})@(\d{1,6})$/.exec(ref);
  return m ? { id: m[1]!, version: Number(m[2]) } : undefined;
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Inlines references to other contracts: `{ "$ref": "CON-001" }` (current approved version) or
 * `{ "$ref": "CON-001@2" }`. Other `$ref`s are left alone.
 */
export function resolveRefs(schema: unknown, set: ContractSet, depth = 0): unknown {
  if (depth > 16) return schema;
  if (Array.isArray(schema)) return schema.map((s) => resolveRefs(s, set, depth + 1));
  if (!isObj(schema)) return schema;
  const ref = schema["$ref"];
  if (typeof ref === "string" && /^CON-\d{3,6}(@\d+)?$/.test(ref)) {
    const id = ref.split("@")[0]!;
    const target = set.contracts.find((c) => c.id === id);
    if (target) return resolveRefs(target.spec, set, depth + 1);
  }
  return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, resolveRefs(v, set, depth + 1)]));
}

/** The part of a contract a binding is checked against. */
export type Part = "response" | "request" | "errors" | "whole";

export function schemaFor(c: ApprovedContract, part: Part, set: ContractSet): unknown {
  if (c.kind !== "http" || part === "whole") return resolveRefs(c.spec, set);
  const spec = isObj(c.spec) ? c.spec : {};
  return resolveRefs(spec[part], set);
}

/** Method and path of an http contract spec (GET and "" when missing or not strings). */
export function httpShape(spec: unknown): { method: string; path: string } {
  const s = isObj(spec) ? spec : {};
  return { method: typeof s["method"] === "string" ? s["method"].toUpperCase() : "GET", path: typeof s["path"] === "string" ? s["path"] : "" };
}

/** `/users/:id`, `/users/{userId}` and `/users/${id}` all normalize to `/users/{}`. */
export function normalizePath(p: string): string[] {
  return p
    .replace(/\?.*$/, "")
    .split("/")
    .filter(Boolean)
    .map((seg) => (/^:[\w-]+$|^\{[^}]*\}$/.test(seg) ? "{}" : seg));
}
