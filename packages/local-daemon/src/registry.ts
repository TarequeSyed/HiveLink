import { HiveLinkError } from "@hivelink/protocol";
import type { PublicFirebase } from "./firebase-public.js";

type Value = { stringValue: string } | { integerValue: string } | { timestampValue: string };
type Fields = Record<string, Value>;

/** Keep in sync with firebase/firestore.rules (writesPerWindow, windowLength). */
export const REGISTRY_WRITES_PER_WINDOW = 20;
export const REGISTRY_WINDOW_MS = 60 * 60_000;

/**
 * Tiny host registry in Firestore, accessed with the signed-in user's own ID token
 * (Firestore REST API); security rules in firebase/firestore.rules enforce who may
 * write what. Layout:
 *   hosts/{hostUid}/servers/{serverId}  { url, updatedAt }       only that host may write
 *   joinCodes/{sha256(code)}            { serverId, roomId, hostUid, expiresAt }
 *   quotas/{uid}                        { total, count, windowStart }  the writer's own rate-limit counter
 *   quotas/{uid}/used/{total}           { target }               one receipt per write
 * Every write is one atomic commit: counter + receipt + document. The rules refuse a write that
 * does not spend exactly one unit, and refuse units beyond the limit until the window has passed.
 * Codes are never stored, only their hash. Nothing in here is a credential.
 */
export class Registry {
  private readonly docs: string;
  private readonly names: string;
  constructor(
    cfg: PublicFirebase,
    private readonly idToken: () => Promise<string>,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.names = `projects/${cfg.projectId}/databases/(default)/documents`;
    this.docs = `${cfg.firestoreBase}/${this.names}`;
  }

  private async send(method: "GET" | "POST", url: string, body?: unknown): Promise<Response> {
    const token = await this.idToken();
    try {
      return await this.fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HiveLinkError("OFFLINE", "Cannot reach Firebase (registry)");
    }
  }

  private async getDoc(path: string): Promise<{ fields: Fields; updateTime: string } | undefined> {
    const res = await this.send("GET", `${this.docs}/${path}`);
    if (res.status === 404) return undefined;
    if (res.status === 403) throw new HiveLinkError("FORBIDDEN", `Registry refused reading ${path.split("/")[0]} (permission denied)`);
    if (!res.ok) throw new HiveLinkError("INTERNAL", `Registry read failed (HTTP ${res.status})`);
    const body = (await res.json()) as { fields?: Fields; updateTime: string };
    return { fields: body.fields ?? {}, updateTime: body.updateTime };
  }

  private async getStrings(path: string): Promise<Record<string, string> | undefined> {
    const d = await this.getDoc(path);
    if (!d) return undefined;
    return Object.fromEntries(Object.entries(d.fields).flatMap(([k, v]) => ("stringValue" in v ? [[k, v.stringValue]] : [])));
  }

  /** One atomic commit: advance the caller's counter, write a receipt, write the document. */
  private async write(uid: string, path: string, data: Record<string, string>): Promise<void> {
    const qPath = `quotas/${uid}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const q = await this.getDoc(qPath);
      const total = q ? Number((q.fields["total"] as { integerValue?: string } | undefined)?.integerValue ?? 0) : 0;
      const count = q ? Number((q.fields["count"] as { integerValue?: string } | undefined)?.integerValue ?? 0) : 0;
      const windowStart = q ? (q.fields["windowStart"] as { timestampValue?: string } | undefined)?.timestampValue : undefined;
      // Which branch of the rule applies is decided by Google's clock; ours may differ, so the second attempt flips it.
      let expired = windowStart ? this.now() >= Date.parse(windowStart) + REGISTRY_WINDOW_MS : true;
      if (attempt === 1 && q) expired = !expired;
      if (q && !expired && count >= REGISTRY_WRITES_PER_WINDOW) {
        const at = windowStart ? new Date(Date.parse(windowStart) + REGISTRY_WINDOW_MS) : undefined;
        throw new HiveLinkError(
          "RATE_LIMITED",
          `Sign-in registry limit reached (${REGISTRY_WRITES_PER_WINDOW} updates per hour per account, to prevent spam).${at ? ` It resets at ${at.toLocaleTimeString()}.` : ""} The host keeps working; only code-only joining waits. The full join link works now.`,
        );
      }
      const quotaFields: Fields = { total: { integerValue: String(total + 1) }, count: { integerValue: String(q && !expired ? count + 1 : 1) } };
      if (q && !expired && windowStart) quotaFields["windowStart"] = { timestampValue: windowStart };
      const writes = [
        {
          update: { name: `${this.names}/${qPath}`, fields: quotaFields },
          ...(q && !expired ? {} : { updateTransforms: [{ fieldPath: "windowStart", setToServerValue: "REQUEST_TIME" }] }),
          currentDocument: q ? { updateTime: q.updateTime } : { exists: false },
        },
        { update: { name: `${this.names}/${qPath}/used/${total + 1}`, fields: { target: { stringValue: path } } }, currentDocument: { exists: false } },
        { update: { name: `${this.names}/${path}`, fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { stringValue: v }])) } },
      ];
      const res = await this.send("POST", `${this.docs}:commit`, { writes });
      if (res.ok) return;
      // 409/400 FAILED_PRECONDITION: another write moved the counter meanwhile; re-read and retry.
      if (res.status === 409 || res.status === 400) continue;
      if (res.status === 403) {
        if (attempt === 0 && q) continue; // maybe the clocks disagree about the window: try the other branch once
        throw new HiveLinkError("FORBIDDEN", `Registry refused writing ${path.split("/")[0]} (permission denied)`);
      }
      throw new HiveLinkError("INTERNAL", `Registry write failed (HTTP ${res.status})`);
    }
    throw new HiveLinkError("CONFLICT", "Registry write kept conflicting with another write; try again.");
  }

  async publishServer(hostUid: string, serverId: string, url: string): Promise<void> {
    await this.write(hostUid, `hosts/${hostUid}/servers/${serverId}`, { url, updatedAt: new Date(this.now()).toISOString() });
  }
  async lookupServer(hostUid: string, serverId: string): Promise<string | undefined> {
    return (await this.getStrings(`hosts/${hostUid}/servers/${serverId}`))?.["url"];
  }
  async publishJoinCode(codeHash: string, entry: { serverId: string; roomId: string; hostUid: string; expiresAt: string }): Promise<void> {
    await this.write(entry.hostUid, `joinCodes/${codeHash}`, entry);
  }
  async lookupJoinCode(codeHash: string): Promise<{ serverId: string; roomId: string; hostUid: string; expiresAt: string } | undefined> {
    const d = await this.getStrings(`joinCodes/${codeHash}`);
    if (!d?.["serverId"] || !d["hostUid"] || !d["roomId"]) return undefined;
    return { serverId: d["serverId"], roomId: d["roomId"], hostUid: d["hostUid"], expiresAt: d["expiresAt"] ?? "" };
  }
}
