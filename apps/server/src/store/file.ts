import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync, ftruncateSync } from "node:fs";
import { join } from "node:path";
import type { Author, Identity, ListItemsQuery, PlanningOp, PostItemRequest, PutBriefRequest, PutDecisionRequest, RepoIdentity } from "@hivelink/protocol";
import type { Actor } from "../planning/rules.js";
import { MemoryStore } from "./memory.js";
import type { EventListener, InviteRecord, PresenceRecord, SessionRecord, Store, UserRef } from "./types.js";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Dates become {"$date": iso} so replay reproduces them exactly. */
function encode(v: unknown): Json {
  if (v instanceof Date) return { $date: v.toISOString() };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encode(x)]));
  return v as Json;
}
function decode(v: Json): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === "object") {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === "$date" && typeof v["$date"] === "string") return new Date(v["$date"]);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  }
  return v;
}

interface JournalEntry {
  v: 1;
  op: string;
  args: Json[];
  ids?: string[];
}

const MUTATIONS = ["createRoom", "createInvite", "revokeInvite", "redeemInvite", "createSession", "revokeSession", "endMembership", "postItem", "putBrief", "putDecision", "applyPlanning"] as const;
type Mutation = (typeof MUTATIONS)[number];

const LOCK_REFRESH_MS = 5_000;
const LOCK_STALE_MS = 20_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Durable local Store for host mode. State lives in a MemoryStore; every mutation
 * is first appended to `journal.jsonl` and fsynced, then applied. On start the
 * journal is replayed (with recorded ids), which reproduces the state exactly.
 * Presence is not journaled: it is ephemeral by design. A lock file prevents two
 * servers from using the same data directory.
 *
 * Limitations: the journal is never compacted (fine for event-sized rooms), and
 * a torn final line from a crash is discarded on the next start.
 */
export class FileStore implements Store {
  readonly kind = "file" as const;
  readonly dir: string;
  private readonly mem: MemoryStore;
  private readonly fd: number;
  private readonly lockPath: string;
  private replayIds: string[] = [];
  private pendingId: string | undefined;
  /** Number of journal entries replayed at startup. */
  readonly replayed: number;
  private closed = false;
  private lockTimer: NodeJS.Timeout | undefined;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.lockPath = join(dir, "server.lock");
    // A live server refreshes the lock file every few seconds. A lock is only honoured if its
    // process exists AND it was refreshed recently: after a crash or sleep the pid may be reused
    // by an unrelated program (seen live: Windows gave it to Microsoft Edge).
    if (existsSync(this.lockPath)) {
      const pid = Number(readFileSync(this.lockPath, "utf8"));
      const fresh = Date.now() - statSync(this.lockPath).mtimeMs < LOCK_STALE_MS;
      if (Number.isInteger(pid) && pid !== process.pid && fresh && pidAlive(pid)) {
        throw new Error(`Another HiveLink server (pid ${pid}) is using ${dir}. Stop it first.`);
      }
    }
    writeFileSync(this.lockPath, String(process.pid), { mode: 0o600 });
    this.lockTimer = setInterval(() => {
      try {
        const now = new Date();
        utimesSync(this.lockPath, now, now);
      } catch {
        /* lock removed; nothing to refresh */
      }
    }, LOCK_REFRESH_MS);
    this.lockTimer.unref();

    this.mem = new MemoryStore({
      newId: () => this.replayIds.shift() ?? this.pendingId ?? randomUUID(),
    });
    const journal = join(dir, "journal.jsonl");
    this.replayed = this.replay(journal);
    this.fd = openSync(journal, "a", 0o600);
  }

  private replay(path: string): number {
    if (!existsSync(path)) return 0;
    const text = readFileSync(path, "utf8");
    const lines = text.split("\n");
    let count = 0;
    let validBytes = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const isLast = i === lines.length - 1;
      if (line.trim() === "") {
        validBytes += Buffer.byteLength(line) + (isLast ? 0 : 1);
        continue;
      }
      let entry: JournalEntry;
      try {
        entry = JSON.parse(line) as JournalEntry;
      } catch {
        // A torn write can only be the final line; anything else is corruption.
        const restIsEmpty = lines.slice(i + 1).every((l) => l.trim() === "");
        if (restIsEmpty) {
          const fd = openSync(path, "r+");
          ftruncateSync(fd, validBytes);
          closeSync(fd);
          break;
        }
        throw new Error(`HiveLink journal is corrupted at line ${i + 1} (${path}). Refusing to start.`);
      }
      if (entry.v !== 1 || !MUTATIONS.includes(entry.op as Mutation)) throw new Error(`Unknown journal entry at line ${i + 1}`);
      this.replayIds = [...(entry.ids ?? [])];
      const mem = this.mem as unknown as Record<Mutation, (...a: unknown[]) => Promise<unknown>>;
      // Failed operations fail identically on replay (synchronously or as a rejection); their outcome is ignored.
      try {
        void mem[entry.op as Mutation](...entry.args.map(decode)).catch(() => undefined);
      } catch {
        /* deterministic failure, same as when it was first applied */
      }
      this.replayIds = [];
      count++;
      validBytes += Buffer.byteLength(line) + (isLast ? 0 : 1);
    }
    return count;
  }

  private record(op: Mutation, args: unknown[], ids?: string[]) {
    if (this.closed) throw new Error("store is closed");
    const entry: JournalEntry = { v: 1, op, args: args.map(encode), ...(ids ? { ids } : {}) };
    writeSync(this.fd, JSON.stringify(entry) + "\n");
    fsyncSync(this.fd);
  }

  // ---- mutations: journal first (durable), then apply ----------------------
  createRoom(input: { roomId: string; name: string; owner: UserRef; repo?: RepoIdentity; now: Date }) {
    this.record("createRoom", [input]);
    return this.mem.createRoom(input);
  }
  createInvite(invite: InviteRecord) {
    this.record("createInvite", [invite]);
    return this.mem.createInvite(invite);
  }
  revokeInvite(roomId: string, inviteId: string, actorUid: string, now: Date) {
    this.record("revokeInvite", [roomId, inviteId, actorUid, now]);
    return this.mem.revokeInvite(roomId, inviteId, actorUid, now);
  }
  redeemInvite(input: { codeHash: string; user: UserRef; repo?: RepoIdentity; allowRepoMismatch: boolean; now: Date }) {
    this.record("redeemInvite", [input]);
    return this.mem.redeemInvite(input);
  }
  createSession(session: SessionRecord) {
    this.record("createSession", [session]);
    return this.mem.createSession(session);
  }
  revokeSession(roomId: string, sessionId: string, actorUid: string, now: Date) {
    this.record("revokeSession", [roomId, sessionId, actorUid, now]);
    return this.mem.revokeSession(roomId, sessionId, actorUid, now);
  }
  endMembership(roomId: string, uid: string, status: "left" | "removed", actorUid: string, now: Date) {
    this.record("endMembership", [roomId, uid, status, actorUid, now]);
    return this.mem.endMembership(roomId, uid, status, actorUid, now);
  }
  postItem(roomId: string, author: Identity, req: PostItemRequest, now: Date) {
    const id = randomUUID();
    this.record("postItem", [roomId, author, req, now], [id]);
    this.pendingId = id;
    try {
      return this.mem.postItem(roomId, author, req, now);
    } finally {
      this.pendingId = undefined;
    }
  }

  putBrief(roomId: string, author: Author, req: PutBriefRequest, now: Date) {
    this.record("putBrief", [roomId, author, req, now]);
    return this.mem.putBrief(roomId, author, req, now);
  }
  putDecision(roomId: string, author: Author, req: PutDecisionRequest, now: Date) {
    const id = randomUUID();
    this.record("putDecision", [roomId, author, req, now], [id]);
    this.pendingId = id;
    try {
      return this.mem.putDecision(roomId, author, req, now);
    } finally {
      this.pendingId = undefined;
    }
  }

  /** The recorded `now` makes replay reproduce lease and expiry decisions exactly. */
  applyPlanning(roomId: string, actor: Actor, req: { requestId: string; op: PlanningOp }, now: Date) {
    this.record("applyPlanning", [roomId, actor, req, now]);
    return this.mem.applyPlanning(roomId, actor, req, now);
  }
  // ---- reads and ephemeral state -----------------------------------------
  getPlanning(roomId: string) {
    return this.mem.getPlanning(roomId);
  }
  getMemory(roomId: string) {
    return this.mem.getMemory(roomId);
  }
  decisionHistory(roomId: string, id: string) {
    return this.mem.decisionHistory(roomId, id);
  }
  getRoom(roomId: string) {
    return this.mem.getRoom(roomId);
  }
  listRoomsForUser(uid: string) {
    return this.mem.listRoomsForUser(uid);
  }
  getMember(roomId: string, uid: string) {
    return this.mem.getMember(roomId, uid);
  }
  listMembers(roomId: string) {
    return this.mem.listMembers(roomId);
  }
  listInvites(roomId: string) {
    return this.mem.listInvites(roomId);
  }
  peekInvite(codeHash: string, now: Date) {
    return this.mem.peekInvite(codeHash, now);
  }
  getSessionByTokenHash(tokenHash: string) {
    return this.mem.getSessionByTokenHash(tokenHash);
  }
  getSession(roomId: string, sessionId: string) {
    return this.mem.getSession(roomId, sessionId);
  }
  listSessions(roomId: string, now: Date) {
    return this.mem.listSessions(roomId, now);
  }
  listItems(roomId: string, query: ListItemsQuery) {
    return this.mem.listItems(roomId, query);
  }
  listEvents(roomId: string, sinceRevision: number, limit: number) {
    return this.mem.listEvents(roomId, sinceRevision, limit);
  }
  getRevision(roomId: string) {
    return this.mem.getRevision(roomId);
  }
  listAudit(roomId: string, limit: number) {
    return this.mem.listAudit(roomId, limit);
  }
  setPresence(roomId: string, sessionId: string, presence: PresenceRecord) {
    return this.mem.setPresence(roomId, sessionId, presence);
  }
  getPresence(roomId: string) {
    return this.mem.getPresence(roomId);
  }
  onEvent(listener: EventListener) {
    return this.mem.onEvent(listener);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.lockTimer);
    closeSync(this.fd);
    try {
      if (readFileSync(this.lockPath, "utf8") === String(process.pid)) rmSync(this.lockPath);
    } catch {
      /* already gone */
    }
    await this.mem.close();
  }
}
