import { z } from "zod";
import { LIMITS } from "./limits.js";

/**
 * Shared project memory (Phase 3): a versioned project brief and structured,
 * versioned decisions. Every change carries the version it was based on, so two
 * people editing at once cannot silently overwrite each other (optimistic
 * concurrency). All versions are kept. Approval workflows come in Phase 4.
 */

const requestId = z
  .string()
  .min(LIMITS.requestIdMin)
  .max(LIMITS.requestIdMax)
  .regex(/^[A-Za-z0-9_.:-]+$/);

export const AuthorSchema = z.object({
  memberId: z.string(),
  displayName: z.string(),
  /** Agent session id, or "human" when a signed-in person made the change directly. */
  sessionId: z.string(),
});
export type Author = z.infer<typeof AuthorSchema>;

export const MEMORY_LIMITS = {
  briefMaxChars: 8000,
  titleMaxChars: 160,
  summaryMaxChars: 4000,
  rationaleMaxChars: 4000,
  affectsMax: 12,
  affectMaxChars: 60,
} as const;

export const DecisionStatusSchema = z.enum(["active", "superseded", "retracted"]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const DecisionIdSchema = z.string().regex(/^DEC-\d{3,6}$/, "decision ids look like DEC-001");

export const BriefSchema = z.object({
  text: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.string(),
  updatedBy: AuthorSchema,
});
export type Brief = z.infer<typeof BriefSchema>;

export const DecisionSchema = z.object({
  id: DecisionIdSchema,
  version: z.number().int().positive(),
  title: z.string(),
  summary: z.string(),
  rationale: z.string().optional(),
  affects: z.array(z.string()),
  status: DecisionStatusSchema,
  author: AuthorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Room revision at which this version was written. */
  revision: z.number().int().positive(),
});
export type Decision = z.infer<typeof DecisionSchema>;

export const MemoryStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  brief: BriefSchema.nullable(),
  decisions: z.array(DecisionSchema),
});
export type MemoryState = z.infer<typeof MemoryStateSchema>;

export const PutBriefRequestSchema = z.object({
  requestId,
  /** Version you edited; 0 when creating the first brief. */
  baseVersion: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(MEMORY_LIMITS.briefMaxChars),
});
export type PutBriefRequest = z.infer<typeof PutBriefRequestSchema>;

const affects = z.array(z.string().trim().min(1).max(MEMORY_LIMITS.affectMaxChars)).max(MEMORY_LIMITS.affectsMax);

export const PutDecisionRequestSchema = z
  .object({
    requestId,
    /** Omit to create a new decision; give it (with baseVersion) to update one. */
    id: DecisionIdSchema.optional(),
    baseVersion: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(MEMORY_LIMITS.titleMaxChars),
    summary: z.string().trim().min(1).max(MEMORY_LIMITS.summaryMaxChars),
    rationale: z.string().trim().max(MEMORY_LIMITS.rationaleMaxChars).optional(),
    affects: affects.optional(),
    status: DecisionStatusSchema.optional(),
  })
  .refine((r) => (r.id === undefined) === (r.baseVersion === undefined), {
    message: "id and baseVersion go together: give both to update a decision, neither to create one",
  });
export type PutDecisionRequest = z.infer<typeof PutDecisionRequestSchema>;

export const PutBriefResponseSchema = z.object({ brief: BriefSchema, revision: z.number().int(), duplicate: z.boolean() });
export const PutDecisionResponseSchema = z.object({ decision: DecisionSchema, revision: z.number().int(), duplicate: z.boolean() });
export type PutBriefResponse = z.infer<typeof PutBriefResponseSchema>;
export type PutDecisionResponse = z.infer<typeof PutDecisionResponseSchema>;

export const DecisionHistorySchema = z.object({ id: DecisionIdSchema, versions: z.array(DecisionSchema) });
export type DecisionHistory = z.infer<typeof DecisionHistorySchema>;
