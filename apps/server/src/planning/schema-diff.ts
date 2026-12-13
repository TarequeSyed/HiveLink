import type { ContractChange } from "@hivelink/protocol";

/**
 * Deterministic comparison of two contract specs (a JSON Schema subset, and an
 * HTTP shape of { method, path, request, response, errors }). It covers the cases
 * that break integrations most often: removed or renamed fields, type changes,
 * new required fields, removed enum values, and changed method or path.
 * Anything it does not understand is reported as "unverified", not as safe.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function typeOf(s: Json): string {
  const t = s["type"];
  if (Array.isArray(t)) return t.map(String).sort().join("|");
  if (typeof t === "string") return t;
  if (Array.isArray(s["enum"])) return "enum";
  if (isObj(s["properties"])) return "object";
  return "any";
}

function diffSchema(a: unknown, b: unknown, path: string, out: ContractChange[]) {
  if (!isObj(a) || !isObj(b)) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, change: "changed (unverified shape)", breaking: true });
    return;
  }
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb && ta !== "any" && tb !== "any") {
    out.push({ path, change: `type changed from ${ta} to ${tb}`, breaking: true });
    return;
  }
  const ea = Array.isArray(a["enum"]) ? (a["enum"] as unknown[]).map((x) => JSON.stringify(x)) : undefined;
  const eb = Array.isArray(b["enum"]) ? (b["enum"] as unknown[]).map((x) => JSON.stringify(x)) : undefined;
  if (ea || eb) {
    for (const v of ea ?? []) if (!(eb ?? []).includes(v)) out.push({ path, change: `enum value ${v} removed`, breaking: true });
    for (const v of eb ?? []) if (!(ea ?? []).includes(v)) out.push({ path, change: `enum value ${v} added`, breaking: true }); // consumers with exhaustive handling break
  }
  if (canonical(a["format"]) !== canonical(b["format"])) out.push({ path, change: `format changed from ${label(a["format"])} to ${label(b["format"])}`, breaking: true });
  const pa = isObj(a["properties"]) ? a["properties"] : {};
  const pb = isObj(b["properties"]) ? b["properties"] : {};
  const ra = new Set(Array.isArray(a["required"]) ? (a["required"] as unknown[]).map(String) : []);
  const rb = new Set(Array.isArray(b["required"]) ? (b["required"] as unknown[]).map(String) : []);
  for (const k of Object.keys(pa)) {
    if (!(k in pb)) out.push({ path: `${path}.${k}`, change: "field removed", breaking: true });
    else diffSchema(pa[k], pb[k], `${path}.${k}`, out);
  }
  for (const k of Object.keys(pb)) {
    if (!(k in pa)) out.push({ path: `${path}.${k}`, change: rb.has(k) ? "required field added" : "optional field added", breaking: rb.has(k) });
  }
  for (const k of rb) if (!ra.has(k) && k in pa) out.push({ path: `${path}.${k}`, change: "became required", breaking: true });
  for (const k of ra) if (!rb.has(k) && k in pb) out.push({ path: `${path}.${k}`, change: "became optional", breaking: true });
  if ("items" in a || "items" in b) diffSchema(a["items"], b["items"], `${path}[]`, out);
}

export function diffSpecs(kind: string, prev: unknown, next: unknown): ContractChange[] {
  const out: ContractChange[] = [];
  if (kind === "http" && isObj(prev) && isObj(next)) {
    for (const k of ["method", "path"] as const) {
      const norm = (v: unknown) => (k === "method" ? label(v).toUpperCase() : label(v));
      if (norm(prev[k]) !== norm(next[k])) out.push({ path: k, change: `${k} changed from ${label(prev[k])} to ${label(next[k])}`, breaking: true });
    }
    for (const k of ["request", "response", "errors"] as const) {
      if (prev[k] === undefined && next[k] === undefined) continue;
      if (prev[k] === undefined) out.push({ path: k, change: `${k} added`, breaking: k === "request" });
      else if (next[k] === undefined) out.push({ path: k, change: `${k} removed`, breaking: true });
      else diffSchema(prev[k], next[k], k, out);
    }
  } else diffSchema(prev, next, "$", out);
  if (out.length === 0 && canonical(prev) !== canonical(next)) out.push({ path: "$", change: "descriptive edit (no structural change detected)", breaking: false });
  return out;
}

/** Short printable form of a spec value. */
function label(v: unknown): string {
  if (v === undefined || v === null) return "none";
  return typeof v === "string" ? v : canonical(v);
}

/** JSON with sorted keys, so key order alone is not a change. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
}
