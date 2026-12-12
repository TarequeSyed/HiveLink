import { createHash } from "node:crypto";
import type { Identity, Item, PostItemRequest, RepoIdentity } from "@hivelink/protocol";
import type { InviteRecord, MemberRecord, RepoCheck, RedeemResult, StoredEvent } from "./types.js";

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
