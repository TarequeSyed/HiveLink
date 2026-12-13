import {
  ErrorBodySchema,
  HiveLinkError,
  InviteCreatedSchema,
  InviteInfoSchema,
  JoinResponseSchema,
  RoomDetailSchema,
  RoomSummarySchema,
  SessionCreatedSchema,
  type InviteCreated,
  type InviteInfo,
  type JoinRequest,
  type JoinResponse,
  type RepoIdentity,
  type RoomDetail,
  type RoomSummary,
  type SessionCreated,
} from "@hivelink/protocol";
import { z } from "zod";
import { freshIdToken } from "./auth.js";
import { normalizeServerUrl, type CredentialStore } from "./credentials.js";

/** Client for the human (signed-in user) API. Refreshes the Firebase ID token as needed. */
export class UserApi {
  readonly serverUrl: string;
  constructor(
    serverUrl: string,
    private readonly creds: CredentialStore,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.serverUrl = normalizeServerUrl(serverUrl);
  }

  private async call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    const token = await freshIdToken(this.serverUrl, this.creds, this.fetchImpl);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.serverUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new HiveLinkError("OFFLINE", `Cannot reach HiveLink server at ${this.serverUrl}`);
    }
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const e = ErrorBodySchema.safeParse(json);
      throw e.success ? new HiveLinkError(e.data.code, e.data.message) : new HiveLinkError("INTERNAL", `HTTP ${res.status}`);
    }
    return json;
  }

  /** Raw call that returns the server's status and body (errors included) instead of throwing. */
  async send(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const token = await freshIdToken(this.serverUrl, this.creds, this.fetchImpl);
    try {
      const res = await this.fetchImpl(`${this.serverUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
      return { status: res.status, body: await res.json().catch(() => ({ code: "INTERNAL", message: `HTTP ${res.status}` })) };
    } catch {
      return { status: 503, body: { code: "OFFLINE", message: `Cannot reach HiveLink server at ${this.serverUrl}` } };
    }
  }

  async createRoom(input: { requestId: string; name: string; repo?: RepoIdentity }): Promise<RoomSummary> {
    return RoomSummarySchema.parse(await this.call("POST", "/v1/rooms", input));
  }
  async listRooms(): Promise<RoomSummary[]> {
    return z.object({ rooms: z.array(RoomSummarySchema) }).parse(await this.call("GET", "/v1/rooms")).rooms;
  }
  async room(roomId: string): Promise<RoomDetail> {
    return RoomDetailSchema.parse(await this.call("GET", `/v1/rooms/${encodeURIComponent(roomId)}`));
  }
  async createInvite(roomId: string, opts: { ttlMinutes?: number; maxUses?: number } = {}): Promise<InviteCreated> {
    return InviteCreatedSchema.parse(await this.call("POST", `/v1/rooms/${encodeURIComponent(roomId)}/invites`, opts));
  }
  async listInvites(roomId: string): Promise<InviteInfo[]> {
    return z.object({ invites: z.array(InviteInfoSchema) }).parse(await this.call("GET", `/v1/rooms/${encodeURIComponent(roomId)}/invites`)).invites;
  }
  async revokeInvite(roomId: string, inviteId: string): Promise<void> {
    await this.call("DELETE", `/v1/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(inviteId)}`);
  }
  async join(req: JoinRequest): Promise<JoinResponse> {
    return JoinResponseSchema.parse(await this.call("POST", "/v1/join", req));
  }
  async createSession(roomId: string, label: string, client: string): Promise<SessionCreated> {
    return SessionCreatedSchema.parse(await this.call("POST", `/v1/rooms/${encodeURIComponent(roomId)}/sessions`, { label, client }));
  }
  async revokeSession(roomId: string, sessionId: string): Promise<void> {
    await this.call("DELETE", `/v1/rooms/${encodeURIComponent(roomId)}/sessions/${encodeURIComponent(sessionId)}`);
  }
  async leave(roomId: string): Promise<void> {
    await this.call("POST", `/v1/rooms/${encodeURIComponent(roomId)}/leave`, {});
  }
  async removeMember(roomId: string, uid: string): Promise<void> {
    await this.call("DELETE", `/v1/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(uid)}`);
  }
}
