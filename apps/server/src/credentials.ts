import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { INVITE_ALPHABET } from "@hivelink/protocol";

/** SHA-256 hex. Inputs are high-entropy random secrets, so a fast hash is appropriate. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** Agent session token: `hl_` + 32 random bytes. Shown to the client once. */
export function newSessionToken(): string {
  return `hl_${randomBytes(32).toString("base64url")}`;
}

/** 10 Crockford base32 characters (about 50 bits). Returned formatted as XXXXX-XXXXX. */
export function newInviteCode(): { code: string; normalized: string } {
  let normalized = "";
  for (let i = 0; i < 10; i++) normalized += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  return { code: `${normalized.slice(0, 5)}-${normalized.slice(5)}`, normalized };
}

/** Deterministic per (user, requestId) so a retried create returns the same room. */
export function roomIdFor(uid: string, requestId: string): string {
  return `room_${createHash("sha256").update(`${uid}\n${requestId}`).digest("base64url").slice(0, 20)}`;
}

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
