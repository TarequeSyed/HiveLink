import { z } from "zod";
import { LIMITS } from "./limits.js";

export const RoleSchema = z.enum(["leader", "member"]);
export type Role = z.infer<typeof RoleSchema>;

const requestId = z
  .string()
  .min(LIMITS.requestIdMin)
  .max(LIMITS.requestIdMax)
  .regex(/^[A-Za-z0-9_.:-]+$/);

/** Normalized remote, e.g. `github.com/org/repo`. Never a raw URL. */
export const RepoIdentitySchema = z.object({
  remote: z
    .string()
    .min(3)
    .max(300)
    .regex(/^[a-z0-9.:-]+\/[a-z0-9._~/-]+$/, "remote must be a normalized host/path without credentials"),
  branch: z.string().max(250).optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .optional(),
});
export type RepoIdentity = z.infer<typeof RepoIdentitySchema>;

export const RoomNameSchema = z.string().trim().min(1).max(80);

export const CreateRoomRequestSchema = z.object({
  requestId,
  name: RoomNameSchema,
  repo: RepoIdentitySchema.optional(),
});
export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;

export const RoomSummarySchema = z.object({
  roomId: z.string(),
  name: z.string(),
  role: RoleSchema,
  repo: RepoIdentitySchema.optional(),
  createdAt: z.string(),
  revision: z.number().int().nonnegative(),
});
export type RoomSummary = z.infer<typeof RoomSummarySchema>;

export const INVITE_LIMITS = {
  ttlMinutesDefault: 60,
  ttlMinutesMax: 7 * 24 * 60,
  maxUsesDefault: 10,
  maxUsesMax: 50,
} as const;

export const CreateInviteRequestSchema = z.object({
  ttlMinutes: z.number().int().min(1).max(INVITE_LIMITS.ttlMinutesMax).default(INVITE_LIMITS.ttlMinutesDefault),
  maxUses: z.number().int().min(1).max(INVITE_LIMITS.maxUsesMax).default(INVITE_LIMITS.maxUsesDefault),
});
export type CreateInviteRequest = z.infer<typeof CreateInviteRequestSchema>;

export const InviteCreatedSchema = z.object({
  inviteId: z.string(),
  /** Shown once. The server stores only a hash. */
  code: z.string(),
  expiresAt: z.string(),
  maxUses: z.number().int(),
});
export type InviteCreated = z.infer<typeof InviteCreatedSchema>;

export const InviteInfoSchema = z.object({
  inviteId: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  maxUses: z.number().int(),
  uses: z.number().int(),
  revoked: z.boolean(),
});
export type InviteInfo = z.infer<typeof InviteInfoSchema>;

/** Invite codes are 10 Crockford base32 characters (about 50 bits), shown as XXXXX-XXXXX. */
export const INVITE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function normalizeInviteCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}
export const InviteCodeSchema = z
  .string()
  .max(40)
  .transform(normalizeInviteCode)
  .pipe(z.string().regex(new RegExp(`^[${INVITE_ALPHABET}]{10}$`), "invalid invite code format"));

export const JoinRequestSchema = z.object({
  code: InviteCodeSchema,
  repo: RepoIdentitySchema.optional(),
  allowRepoMismatch: z.boolean().default(false),
});
export type JoinRequest = z.input<typeof JoinRequestSchema>;

export const RepoCheckSchema = z.enum(["match", "mismatch_allowed", "room_has_no_repo"]);
export const JoinResponseSchema = z.object({
  roomId: z.string(),
  roomName: z.string(),
  role: RoleSchema,
  repoCheck: RepoCheckSchema,
  alreadyMember: z.boolean(),
});
export type JoinResponse = z.infer<typeof JoinResponseSchema>;

export const CreateSessionRequestSchema = z.object({
  label: z.string().trim().min(1).max(120),
  client: z.string().trim().min(1).max(60),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const SessionCreatedSchema = z.object({
  sessionId: z.string(),
  /** Shown once. The server stores only a hash. */
  token: z.string(),
  expiresAt: z.string(),
});
export type SessionCreated = z.infer<typeof SessionCreatedSchema>;

export const PresenceStateSchema = z.enum(["online", "offline", "unknown"]);
export type PresenceState = z.infer<typeof PresenceStateSchema>;

export const MemberViewSchema = z.object({
  uid: z.string(),
  displayName: z.string(),
  role: RoleSchema,
  joinedAt: z.string(),
});
export type MemberView = z.infer<typeof MemberViewSchema>;

export const SessionViewSchema = z.object({
  sessionId: z.string(),
  memberUid: z.string(),
  label: z.string(),
  client: z.string(),
  createdAt: z.string(),
  presence: PresenceStateSchema,
  lastSeen: z.string().optional(),
  /** Last status the agent explicitly reported. Not inferred. */
  reportedStatus: z.string().optional(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;

export const RoomDetailSchema = z.object({
  roomId: z.string(),
  name: z.string(),
  repo: RepoIdentitySchema.optional(),
  createdAt: z.string(),
  revision: z.number().int().nonnegative(),
  you: z.object({ uid: z.string(), role: RoleSchema }),
  members: z.array(MemberViewSchema),
  sessions: z.array(SessionViewSchema),
});
export type RoomDetail = z.infer<typeof RoomDetailSchema>;

export const HeartbeatRequestSchema = z.object({
  status: z.string().trim().max(120).optional(),
});

export const EventTypeSchema = z.enum([
  "room.created",
  "member.joined",
  "member.left",
  "member.removed",
  "invite.created",
  "invite.revoked",
  "session.created",
  "session.revoked",
  "message",
  "decision",
  "memory.brief",
  "planning",
]);
export type EventType = z.infer<typeof EventTypeSchema>;

export const RoomEventSchema = z.object({
  revision: z.number().int().positive(),
  type: EventTypeSchema,
  at: z.string(),
  actorUid: z.string(),
  actorSessionId: z.string().optional(),
  /** Small, non-secret summary. Message and decision bodies are in `item`. */
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export type RoomEvent = z.infer<typeof RoomEventSchema>;

export const ListEventsResponseSchema = z.object({
  events: z.array(RoomEventSchema),
  revision: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type ListEventsResponse = z.infer<typeof ListEventsResponseSchema>;

/** Public, non-secret server configuration so users never configure Firebase themselves. */
export const ServerConfigSchema = z.object({
  protocolVersion: z.number().int(),
  authMode: z.enum(["emulator", "firebase", "test", "local"]),
  /** Fingerprint of the host server's signing key. Clients pin it and require a signed proof before using a changed URL. */
  serverId: z.string().optional(),
  /** Google (Firebase) uid of the host, so clients can find the host's registry entry. */
  hostUid: z.string().optional(),
  firebaseProjectId: z.string().optional(),
  firebaseApiKey: z.string().optional(),
  authEmulatorUrl: z.string().optional(),
});
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

/** Committed, non-secret project configuration (hivelink.config.json). */
export const ProjectConfigSchema = z.object({
  format_version: z.literal(1),
  serverUrl: z.string().url(),
  roomId: z.string().min(1).max(100),
  project: z.string().min(1).max(80),
  /** Host mode: pinned host server identity and the host's uid (for finding a changed address). */
  serverId: z.string().max(100).optional(),
  hostUid: z.string().max(128).optional(),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export const PROJECT_CONFIG_FILE = "hivelink.config.json";


/** Host mode: creating an account requires a currently valid invite code (it is not consumed). */
export const CreateAccountRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(60),
  code: InviteCodeSchema,
});
export const AccountCreatedSchema = z.object({ uid: z.string(), token: z.string() });
export type AccountCreated = z.infer<typeof AccountCreatedSchema>;

/**
 * Parses a join link `https://host.example/join#ABCDE-FGHJK` or a bare code.
 * The code is in the URL fragment, which HTTP clients never send to a server.
 */
export function parseJoinLink(input: string): { serverUrl?: string; code: string } {
  const s = input.trim();
  const hash = s.indexOf("#");
  if (hash < 0 || !/^https?:\/\//i.test(s)) return { code: s };
  const url = new URL(s.slice(0, hash));
  const path = url.pathname.replace(/\/+$/, "").replace(/\/join$/, "");
  return { serverUrl: `${url.origin}${path}`, code: s.slice(hash + 1) };
}

export const joinLink = (serverUrl: string, code: string) => `${serverUrl.replace(/\/+$/, "")}/join#${code}`;
