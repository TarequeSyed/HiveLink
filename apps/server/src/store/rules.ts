import { createHash } from "node:crypto";
import type { Author, Brief, Decision, Identity, Item, PostItemRequest, PutBriefRequest, PutDecisionRequest, RepoIdentity } from "@hivelink/protocol";
import { StaleVersionError, type InviteRecord, type MemberRecord, type RepoCheck, type RedeemResult, type StoredEvent } from "./types.js";

/** Domain rules shared by every Store implementation, so they cannot drift apart. */

export function itemFingerprint(req: PostItemRequest): string {
  return createHash("sha256")
    .update(JSON.stringify([req.kind, req.title ?? null, req.body]))
    .digest("hex");
}

export function requestKey(memberId: string, requestId: string): string {
  return `${memberId}__${requestId}`;
}

export function buildItemEvent(
  revision: number,
  id: string,
  author: Identity,
  req: PostItemRequest,
  now: Date,
): StoredEvent {
  const item: Item = {
    id,
    revision,
    kind: req.kind,
    ...(req.title !== undefined ? { title: req.title } : {}),
    body: req.body,
    author,
    createdAt: now.toISOString(),
  };
  return {
    revision,
    type: req.kind,
    at: item.createdAt,
    actorUid: author.memberId,
    actorSessionId: author.sessionId,
    data: { itemId: id },
    feed: "item",
    item,
  };
}

export function systemEvent(
  revision: number,
  type: StoredEvent["type"],
  actorUid: string,
  now: Date,
  data: StoredEvent["data"] = {},
): StoredEvent {
  return { revision, type, at: now.toISOString(), actorUid, data, feed: "system" };
}

/** Decides whether an invite can be redeemed. Returns a failure or undefined. */
export function checkInvite(
  invite: InviteRecord | undefined,
  now: Date,
): Extract<RedeemResult, { ok: false }> | undefined {
  if (!invite) return { ok: false, reason: "not_found" };
  if (invite.revoked) return { ok: false, reason: "revoked" };
  if (Date.parse(invite.expiresAt) <= now.getTime()) return { ok: false, reason: "expired" };
  if (invite.uses >= invite.maxUses) return { ok: false, reason: "exhausted" };
  return undefined;
}

export function checkRepo(
  roomRepo: RepoIdentity | undefined,
  joinerRepo: RepoIdentity | undefined,
  allowMismatch: boolean,
): RepoCheck | "repo_mismatch" {
  if (!roomRepo) return "room_has_no_repo";
  if (joinerRepo && joinerRepo.remote === roomRepo.remote) return "match";
  return allowMismatch ? "mismatch_allowed" : "repo_mismatch";
}

export function isActive(member: MemberRecord | undefined): member is MemberRecord {
  return member?.status === "active";
}

export function padRevision(revision: number): string {
  return String(revision).padStart(12, "0");
}

// ---- shared memory (Phase 3) ---------------------------------------------------

export function briefFingerprint(req: PutBriefRequest): string {
  return createHash("sha256").update(JSON.stringify(["brief", req.baseVersion, req.text])).digest("hex");
}

export function decisionFingerprint(req: PutDecisionRequest): string {
  return createHash("sha256")
    .update(JSON.stringify(["decision", req.id ?? null, req.baseVersion ?? null, req.title, req.summary, req.rationale ?? null, req.affects ?? null, req.status ?? null]))
    .digest("hex");
}

export const decisionIdFor = (n: number) => `DEC-${String(n).padStart(3, "0")}`;

/** Builds the next version of a decision (or version 1 when `prev` is undefined). */
export function buildDecision(id: string, prev: Decision | undefined, req: PutDecisionRequest, author: Author, now: Date, revision: number): Decision {
  const at = now.toISOString();
  const rationale = req.rationale ?? prev?.rationale;
  return {
    id,
    version: (prev?.version ?? 0) + 1,
    title: req.title,
    summary: req.summary,
    ...(rationale ? { rationale } : {}),
    affects: req.affects ?? prev?.affects ?? [],
    status: req.status ?? prev?.status ?? "active",
    author,
    createdAt: prev?.createdAt ?? at,
    updatedAt: at,
    revision,
  };
}

/** One event per decision version: an item in the shared feed that points at the decision. */
export function decisionEvent(decision: Decision, itemId: string): StoredEvent {
  const item: Item = {
    id: itemId,
    revision: decision.revision,
    kind: "decision",
    title: decision.title,
    body: decision.summary,
    author: decision.author,
    createdAt: decision.updatedAt,
    decisionId: decision.id,
    decisionVersion: decision.version,
  };
  return {
    revision: decision.revision,
    type: "decision",
    at: decision.updatedAt,
    actorUid: decision.author.memberId,
    actorSessionId: decision.author.sessionId,
    data: { itemId, decisionId: decision.id, version: decision.version, status: decision.status },
    feed: "item",
    item,
    decision,
  };
}

export function briefEvent(brief: Brief, revision: number): StoredEvent {
  return {
    revision,
    type: "memory.brief",
    at: brief.updatedAt,
    actorUid: brief.updatedBy.memberId,
    actorSessionId: brief.updatedBy.sessionId,
    data: { version: brief.version },
    feed: "system",
    brief,
  };
}

// ---- planning (Phase 4) --------------------------------------------------------

export function planningFingerprint(op: unknown): string {
  return createHash("sha256").update(JSON.stringify(["planning", op])).digest("hex");
}

export function planningEvent(revision: number, author: Author, now: Date, data: StoredEvent["data"]): StoredEvent {
  const d = { ...data };
  if (typeof d["summary"] === "string" && d["summary"].length > 240) d["summary"] = `${d["summary"].slice(0, 237)}...`;
  return { revision, type: "planning", at: now.toISOString(), actorUid: author.memberId, actorSessionId: author.sessionId, data: d, feed: "system" };
}

/** Stale-version check shared by every store. */
export function checkBase(what: string, current: number, base: number) {
  if (current !== base) throw new StaleVersionError(what, current);
}
