/**
 * - error: the code contradicts an approved contract (fails the check).
 * - warning: likely drift that does not break the contract (fails only with --strict).
 * - unverified: HiveLink could not check something it was asked to (fails only with --strict).
 * - note: information, never fails.
 */
export type Severity = "error" | "warning" | "unverified" | "note";

export interface Diagnostic {
  severity: Severity;
  code: string;
  /** Contract reference (CON-001@2), or a label such as "generated types" or "snapshot". */
  contract: string;
  file?: string;
  line?: number;
  column?: number;
  /** JSON path inside the contract, e.g. $.userId */
  path?: string;
  expected?: string;
  observed?: string;
  message: string;
  remedy?: string;
  producers?: string[];
  consumers?: string[];
}

/** Deterministic exit codes for scripts, git hooks and CI. */
export const EXIT = { ok: 0, violations: 1, cannotCheck: 2 } as const;
