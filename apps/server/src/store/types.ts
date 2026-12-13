import type {
  Author,
  Brief,
  Decision,
  MemoryState,
  PutBriefRequest,
  PutBriefResponse,
  PutDecisionRequest,
  PutDecisionResponse,
  Identity,
  Item,
  ListItemsQuery,
  ListItemsResponse,
  PostItemRequest,
  PostItemResponse,
  RepoIdentity,
  Role,
  RoomEvent,
  PlanningOp,
  PlanningOpResponse,
  PlanningState,
} from "@hivelink/protocol";
import type { Actor } from "../planning/rules.js";

export interface UserRef {
  uid: string;
  displayName: string;
}

export interface RoomRecord {
  roomId: string;
  name: string;
  ownerUid: string;
  repo?: RepoIdentity;
  createdAt: string;
  revision: number;
}

export type MemberStatus = "active" | "left" | "removed";

export interface MemberRecord {
  roomId: string;
  uid: string;
  displayName: string;
  role: Role;
  status: MemberStatus;
  joinedAt: string;
  updatedAt: string;
}

export interface InviteRecord {
  inviteId: string;
  roomId: string;
  codeHash: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  maxUses: number;
  uses: number;
  revoked: boolean;
}

export interface SessionRecord {
  sessionId: string;
  roomId: string;
  memberUid: string;
  displayName: string;
  label: string;
  client: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}

export interface StoredEvent extends RoomEvent {
  feed: "item" | "system";
  item?: Item;
  /** Memory events carry the new state, so stores can rebuild memory from the log. */
  decision?: Decision;
  brief?: Brief;
}

export interface AuditRecord {
  at: string;
  actorUid: string;
  action: string;
  details: Record<string, string | number | boolean>;
}

export interface PresenceRecord {
  lastSeenMs: number;
  connected: boolean;
  status?: string;
}

export type RepoCheck = "match" | "mismatch_allowed" | "room_has_no_repo";

export type RedeemResult =
  | { ok: true; room: RoomRecord; member: MemberRecord; alreadyMember: boolean; repoCheck: RepoCheck }
  | { ok: false; reason: "not_found" | "expired" | "revoked" | "exhausted" | "repo_mismatch" | "removed" };

export type EventListener = (roomId: string, event: StoredEvent) => void;

/**
 * Storage abstraction. The server depends only on this interface. Implementations:
 * in-memory (tests, local experiments) and Firebase (Firestore for durable state,
 * Realtime Database for presence). A PostgreSQL implementation can be added later
 * without changing the server. Every mutation that changes shared state appends
 * a room event with the next monotonic revision, atomically.
 */
export interface Store {
  readonly kind: "memory" | "firebase" | "file";
  createRoom(input: { roomId: string; name: string; owner: UserRef; repo?: RepoIdentity; now: Date }): Promise<{
    room: RoomRecord;
    created: boolean;
  }>;
  getRoom(roomId: string): Promise<RoomRecord | undefined>;
  listRoomsForUser(uid: string): Promise<{ room: RoomRecord; member: MemberRecord }[]>;
  getMember(roomId: string, uid: string): Promise<MemberRecord | undefined>;
  listMembers(roomId: string): Promise<MemberRecord[]>;

  createInvite(invite: InviteRecord): Promise<void>;
  listInvites(roomId: string): Promise<InviteRecord[]>;
  revokeInvite(roomId: string, inviteId: string, actorUid: string, now: Date): Promise<boolean>;
  /** Read-only: whether an invite could currently be redeemed (used to gate host-mode account creation). */
  peekInvite(codeHash: string, now: Date): Promise<boolean>;
  /** Atomic: validates the invite, consumes one use and adds the member. */
  redeemInvite(input: {
    codeHash: string;
    user: UserRef;
    repo?: RepoIdentity;
    allowRepoMismatch: boolean;
    now: Date;
  }): Promise<RedeemResult>;

  createSession(session: SessionRecord): Promise<void>;
  getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | undefined>;
  getSession(roomId: string, sessionId: string): Promise<SessionRecord | undefined>;
  /** Sessions that are neither revoked nor expired. */
  listSessions(roomId: string, now: Date): Promise<SessionRecord[]>;
  revokeSession(roomId: string, sessionId: string, actorUid: string, now: Date): Promise<boolean>;
  /** Marks the member left or removed and revokes all their sessions, atomically. */
  endMembership(
    roomId: string,
    uid: string,
    status: "left" | "removed",
    actorUid: string,
    now: Date,
  ): Promise<{ revokedSessionIds: string[] }>;

  postItem(roomId: string, author: Identity, req: PostItemRequest, now: Date): Promise<PostItemResponse>;

  /** Shared memory. Mutations check baseVersion and throw StaleVersionError on a mismatch. */
  getMemory(roomId: string): Promise<MemoryState>;
  putBrief(roomId: string, author: Author, req: PutBriefRequest, now: Date): Promise<PutBriefResponse>;
  /** Creates or updates a decision; also appends a "decision" item announcing it. */
  putDecision(roomId: string, author: Author, req: PutDecisionRequest, now: Date): Promise<PutDecisionResponse>;
  decisionHistory(roomId: string, id: string): Promise<Decision[]>;

  /** Planning (Phase 4): proposals, contracts, tasks and reservations for one room. */
  getPlanning(roomId: string): Promise<{ state: PlanningState; revision: number }>;
  /**
   * Applies one planning operation atomically with the room revision and appends a
   * "planning" event. Idempotent per (member, requestId). Throws PlanningError.
   */
  applyPlanning(roomId: string, actor: Actor, req: { requestId: string; op: PlanningOp }, now: Date): Promise<PlanningOpResponse>;
  listItems(roomId: string, query: ListItemsQuery): Promise<ListItemsResponse>;
  listEvents(roomId: string, sinceRevision: number, limit: number): Promise<{ events: StoredEvent[]; revision: number; hasMore: boolean }>;
  getRevision(roomId: string): Promise<number>;
  listAudit(roomId: string, limit: number): Promise<AuditRecord[]>;

  setPresence(roomId: string, sessionId: string, presence: PresenceRecord): Promise<void>;
  getPresence(roomId: string): Promise<Record<string, PresenceRecord>>;

  onEvent(listener: EventListener): () => void;
  close(): Promise<void>;
}

export class RequestIdConflictError extends Error {
  constructor() {
    super("requestId was already used with a different payload");
    this.name = "RequestIdConflictError";
  }
}

/** Someone else changed this since you read it. Carries the current version so the caller can reload. */
export class StaleVersionError extends Error {
  constructor(
    readonly what: string,
    readonly currentVersion: number,
  ) {
    super(`${what} changed since you read it (now version ${currentVersion}). Reload and apply your change again.`);
    this.name = "StaleVersionError";
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}
