import { HiveLinkError } from "@hivelink/protocol";
import type { PublicFirebase } from "./firebase-public.js";

type Fields = Record<string, { stringValue: string }>;

/**
 * Tiny host registry in Firestore, accessed with the signed-in user's own ID token
 * (Firestore REST API); security rules in firebase/firestore.rules enforce who may
 * write what. Layout:
 *   hosts/{hostUid}/servers/{serverId}  { url, updatedAt }       only that host may write
 *   joinCodes/{sha256(code)}            { serverId, roomId, hostUid, expiresAt }
 * Codes are never stored, only their hash. Nothing in here is a credential.
 */
export class Registry {
  private readonly docs: string;
  constructor(
    cfg: PublicFirebase,
    private readonly idToken: () => Promise<string>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.docs = `${cfg.firestoreBase}/projects/${cfg.projectId}/databases/(default)/documents`;
  }

  private async call(method: "GET" | "PATCH", path: string, data?: Record<string, string>): Promise<Record<string, string> | undefined> {
    const token = await this.idToken();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.docs}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(data ? { "content-type": "application/json" } : {}) },
        ...(data ? { body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { stringValue: v }])) satisfies Fields }) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HiveLinkError("OFFLINE", "Cannot reach Firebase (registry)");
    }
    if (method === "GET" && res.status === 404) return undefined;
    if (res.status === 403) throw new HiveLinkError("FORBIDDEN", `Registry refused ${method} ${path.split("/")[0]} (permission denied)`);
    if (!res.ok) throw new HiveLinkError("INTERNAL", `Registry ${method} failed (HTTP ${res.status})`);
    const body = (await res.json()) as { fields?: Fields };
    return Object.fromEntries(Object.entries(body.fields ?? {}).map(([k, v]) => [k, v.stringValue]));
  }

  async publishServer(hostUid: string, serverId: string, url: string): Promise<void> {
    await this.call("PATCH", `hosts/${hostUid}/servers/${serverId}`, { url, updatedAt: new Date().toISOString() });
  }
  async lookupServer(hostUid: string, serverId: string): Promise<string | undefined> {
    return (await this.call("GET", `hosts/${hostUid}/servers/${serverId}`))?.["url"];
  }
  async publishJoinCode(codeHash: string, entry: { serverId: string; roomId: string; hostUid: string; expiresAt: string }): Promise<void> {
    await this.call("PATCH", `joinCodes/${codeHash}`, entry);
  }
  async lookupJoinCode(codeHash: string): Promise<{ serverId: string; roomId: string; hostUid: string; expiresAt: string } | undefined> {
    const d = await this.call("GET", `joinCodes/${codeHash}`);
    if (!d?.["serverId"] || !d["hostUid"] || !d["roomId"]) return undefined;
    return { serverId: d["serverId"], roomId: d["roomId"], hostUid: d["hostUid"], expiresAt: d["expiresAt"] ?? "" };
  }
}
