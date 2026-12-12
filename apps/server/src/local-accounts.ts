import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hashSecret, newId } from "./credentials.js";
import type { IdentityVerifier, VerifiedUser } from "./identity.js";

const FileSchema = z.object({
  version: z.literal(1),
  serverId: z.string(),
  accounts: z.record(z.string(), z.object({ uid: z.string(), displayName: z.string(), createdAt: z.string() })),
});

/**
 * Host-mode identity provider (Phase 2b Step 1). The host's server issues each
 * person an account credential (`hla_` + 32 random bytes); only its SHA-256 hash
 * is stored, in `<dataDir>/server.json` (mode 0600). Creating an account requires
 * a valid invite code (checked by the route). This proves possession of an invite,
 * not a verified real-world identity; Google sign-in replaces it in Step 2.
 */
export class LocalAccountVerifier implements IdentityVerifier {
  readonly mode = "local" as const;
  readonly serverId: string;
  private readonly path: string;
  private data: z.infer<typeof FileSchema>;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.path = join(dataDir, "server.json");
    const parsed = existsSync(this.path) ? FileSchema.safeParse(JSON.parse(readFileSync(this.path, "utf8"))) : undefined;
    if (parsed && !parsed.success) throw new Error(`${this.path} is invalid; refusing to start`);
    this.data = parsed?.data ?? { version: 1, serverId: `srv_${randomBytes(12).toString("hex")}`, accounts: {} };
    this.serverId = this.data.serverId;
    this.save();
  }

  private save() {
    const tmp = `${this.path}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  createAccount(displayName: string): { uid: string; token: string } {
    const token = `hla_${randomBytes(32).toString("base64url")}`;
    const uid = newId("u");
    this.data.accounts[hashSecret(token)] = { uid, displayName: displayName.trim().slice(0, 60), createdAt: new Date().toISOString() };
    this.save();
    return { uid, token };
  }

  verify(token: string): Promise<VerifiedUser | undefined> {
    if (!token.startsWith("hla_")) return Promise.resolve(undefined);
    const a = this.data.accounts[hashSecret(token)];
    return Promise.resolve(a ? { uid: a.uid, displayName: a.displayName } : undefined);
  }

  publicConfig() {
    return { serverId: this.serverId };
  }

  close() {
    return Promise.resolve();
  }
}
