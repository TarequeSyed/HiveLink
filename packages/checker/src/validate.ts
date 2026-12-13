import { Ajv } from "ajv";
import { parseRef, schemaFor, type ContractSet, type Part } from "./contracts.js";

export interface ValueError {
  path: string;
  message: string;
}

/**
 * Validates a real value (a response body, a fixture, a request) against an approved contract
 * with a standard JSON Schema validator. For consumer/provider contract tests.
 */
export function validateValue(set: ContractSet, ref: string, value: unknown, part: Part = "response"): { valid: boolean; errors: ValueError[] } {
  const r = parseRef(ref);
  if (!r) throw new Error(`Not a contract reference: ${ref} (expected CON-001@2)`);
  const c = set.contracts.find((x) => x.id === r.id);
  if (!c) throw new Error(`${r.id} has no approved version.`);
  if (c.version !== r.version) throw new Error(`${ref} is not the approved version (approved: ${c.ref}).`);
  const schema = schemaFor(c, c.kind === "http" ? part : "whole", set);
  if (schema === undefined) throw new Error(`${ref} defines no ${part} schema.`);
  const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
  const fn = ajv.compile(schema as object);
  const valid = fn(value);
  return { valid, errors: (fn.errors ?? []).map((e) => ({ path: e.instancePath || "$", message: `${e.message ?? "invalid"}${e.params && "additionalProperty" in e.params ? ` (${String(e.params["additionalProperty"])})` : ""}` })) };
}

/** Throws a readable error when the value does not match. Use it in tests. */
export function assertMatchesContract(set: ContractSet, ref: string, value: unknown, part: Part = "response") {
  const r = validateValue(set, ref, value, part);
  if (!r.valid) throw new Error(`Value does not match ${ref} ${part}:\n${r.errors.map((e) => `  ${e.path}: ${e.message}`).join("\n")}`);
}
