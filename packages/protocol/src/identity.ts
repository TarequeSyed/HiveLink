import { createHash, createPublicKey, verify } from "node:crypto";

/** Message a host server signs to prove it holds the key behind its serverId. */
export const identityMessage = (nonce: string) => `hivelink-server-identity:v1:${nonce}`;

/** serverId is derived from the server's Ed25519 public key (SPKI DER, base64). */
export function serverIdForPublicKey(spkiDerBase64: string): string {
  return `srv_${createHash("sha256").update(Buffer.from(spkiDerBase64, "base64")).digest("hex").slice(0, 32)}`;
}

/** True only if `proof` is a valid signature over the nonce by the key whose fingerprint is `expectedServerId`. */
export function verifyIdentityProof(
  proof: { serverId?: unknown; publicKey?: unknown; signature?: unknown },
  nonce: string,
  expectedServerId: string,
): boolean {
  if (typeof proof.publicKey !== "string" || typeof proof.signature !== "string") return false;
  if (serverIdForPublicKey(proof.publicKey) !== expectedServerId) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(proof.publicKey, "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(identityMessage(nonce)), key, Buffer.from(proof.signature, "base64"));
  } catch {
    return false;
  }
}
