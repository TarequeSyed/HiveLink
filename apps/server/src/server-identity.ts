import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { identityMessage, serverIdForPublicKey } from "@hivelink/protocol";

/**
 * A host server's cryptographic identity (Ed25519). The private key lives in
 * `<dataDir>/server-key.pem` (mode 0600) and never leaves the host. The serverId
 * is the public key's fingerprint, so another server cannot claim it. Clients pin
 * the serverId at join time and, before sending credentials to a changed address,
 * require a fresh signature over a random nonce (GET /v1/identity).
 */
export class ServerIdentity {
  readonly serverId: string;
  readonly publicKeyDer: string;
  private readonly key: KeyObject;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const path = join(dataDir, "server-key.pem");
    if (existsSync(path)) {
      this.key = createPrivateKey(readFileSync(path, "utf8"));
    } else {
      const { privateKey } = generateKeyPairSync("ed25519");
      const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
      writeFileSync(tmp, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
      renameSync(tmp, path);
      this.key = privateKey;
    }
    this.publicKeyDer = createPublicKey(this.key).export({ type: "spki", format: "der" }).toString("base64");
    this.serverId = serverIdForPublicKey(this.publicKeyDer);
  }

  prove(nonce: string) {
    return { serverId: this.serverId, publicKey: this.publicKeyDer, signature: sign(null, Buffer.from(identityMessage(nonce)), this.key).toString("base64") };
  }
}
