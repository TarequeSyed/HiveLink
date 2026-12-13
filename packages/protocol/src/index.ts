import { z } from "zod";

/** Protocol version. Bump when wire shapes change incompatibly. */
export const PROTOCOL_VERSION = 1;

import { LIMITS } from "./limits.js";
export { LIMITS };

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_INPUT",
  "STALE_REVISION",
  "RATE_LIMITED",
  "CONFLICT",
  "REPO_MISMATCH",
  "OFFLINE",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorBodySchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  revision: z.number().int().nonnegative().optional(),
  /** On STALE_REVISION: the current version of the thing you tried to change. */
  currentVersion: z.number().int().nonnegative().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const ItemKindSchema = z.enum(["message", "decision"]);
export type ItemKind = z.infer<typeof ItemKindSchema>;

export const IdentitySchema = z.object({
  memberId: z.string(),
  displayName: z.string(),
  sessionId: z.string(),
});
export type Identity = z.infer<typeof IdentitySchema>;

export const PostItemRequestSchema = z.object({
  requestId: z
    .string()
    .min(LIMITS.requestIdMin)
    .max(LIMITS.requestIdMax)
    .regex(/^[A-Za-z0-9_.:-]+$/),
  kind: ItemKindSchema,
  title: z.string().min(1).max(LIMITS.titleMaxChars).optional(),
  body: z.string().min(1).max(LIMITS.bodyMaxChars),
});
export type PostItemRequest = z.infer<typeof PostItemRequestSchema>;

export const ItemSchema = z.object({
  id: z.string(),
  revision: z.number().int().positive(),
  kind: ItemKindSchema,
  title: z.string().optional(),
  body: z.string(),
  author: IdentitySchema,
  createdAt: z.string(),
  /** Set when this item announces a shared-memory decision version. */
  decisionId: z.string().optional(),
  decisionVersion: z.number().int().positive().optional(),
});
export type Item = z.infer<typeof ItemSchema>;

export const PostItemResponseSchema = z.object({
  item: ItemSchema,
  revision: z.number().int().nonnegative(),
  /** True when the requestId was already seen and the original item is returned. */
  duplicate: z.boolean(),
});
export type PostItemResponse = z.infer<typeof PostItemResponseSchema>;

export const ListItemsQuerySchema = z.object({
  sinceRevision: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageMax).default(LIMITS.pageDefault),
  kind: ItemKindSchema.optional(),
});
export type ListItemsQuery = z.infer<typeof ListItemsQuerySchema>;

export const ListItemsResponseSchema = z.object({
  items: z.array(ItemSchema),
  revision: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type ListItemsResponse = z.infer<typeof ListItemsResponseSchema>;

export const RoomStatusSchema = z.object({
  roomId: z.string(),
  roomName: z.string(),
  revision: z.number().int().nonnegative(),
  identity: IdentitySchema,
});
export type RoomStatus = z.infer<typeof RoomStatusSchema>;

/** Thrown by clients when the server returns a typed error. */
export class HiveLinkError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly revision?: number,
    public readonly currentVersion?: number,
  ) {
    super(message);
    this.name = "HiveLinkError";
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bhl_[A-Za-z0-9_-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\b(?:sk|pk|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{16,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/gi,
];

/** Masks token-like and credential-like strings. Best effort, not a guarantee. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}
export { HiveLinkClient, type ClientOptions } from "./client.js";
export * from "./rooms.js";
import { RoomEventSchema } from "./rooms.js";

/** A room event as delivered on the stream and by GET /v1/events. Messages and decisions carry their item. */
export const StreamEventSchema = RoomEventSchema.extend({ item: ItemSchema.optional() });
export type StreamEvent = z.infer<typeof StreamEventSchema>;
export const ListStreamEventsResponseSchema = z.object({
  events: z.array(StreamEventSchema),
  revision: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type ListStreamEventsResponse = z.infer<typeof ListStreamEventsResponseSchema>;
export * from "./repo.js";

export { identityMessage, serverIdForPublicKey, verifyIdentityProof } from "./identity.js";

export * from "./memory.js";
export * from "./planning.js";
