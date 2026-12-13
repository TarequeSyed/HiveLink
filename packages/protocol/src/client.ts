import {
  PlanningOpResponseSchema,
  PlanningViewSchema,
  type PlanningOpRequest,
  type PlanningOpResponse,
  type PlanningView,
  DecisionHistorySchema,
  MemoryStateSchema,
  PutBriefResponseSchema,
  PutDecisionResponseSchema,
  type DecisionHistory,
  type MemoryState,
  type PutBriefRequest,
  type PutBriefResponse,
  type PutDecisionRequest,
  type PutDecisionResponse,
  ErrorBodySchema,
  HiveLinkError,
  ListItemsResponseSchema,
  PostItemResponseSchema,
  RoomStatusSchema,
  type ItemKind,
  type ListItemsResponse,
  type PostItemResponse,
  type RoomStatus,
} from "./index.js";

export interface ClientOptions {
  serverUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Extra non-secret headers, e.g. the workspace path when talking to the local daemon. */
  headers?: Record<string, string>;
}

/** Minimal typed HTTP client for the HiveLink coordination API. */
export class HiveLinkClient {
  private readonly base: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Record<string, string>;

  constructor(opts: ClientOptions) {
    this.base = opts.serverUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.extraHeaders = opts.headers ?? {};
  }

  private async request(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          ...this.extraHeaders,
          authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Message intentionally omits the URL details beyond host to avoid leaking credentials.
      throw new HiveLinkError("INTERNAL", `Cannot reach HiveLink server at ${this.base} (offline or timed out)`);
    }
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const parsed = ErrorBodySchema.safeParse(json);
      if (parsed.success) {
        throw new HiveLinkError(parsed.data.code, parsed.data.message, parsed.data.revision, parsed.data.currentVersion);
      }
      throw new HiveLinkError("INTERNAL", `Unexpected server response (HTTP ${res.status})`);
    }
    return json;
  }

  async status(): Promise<RoomStatus> {
    return RoomStatusSchema.parse(await this.request("GET", "/v1/room/status"));
  }

  async post(input: {
    requestId: string;
    kind: ItemKind;
    title?: string | undefined;
    body: string;
  }): Promise<PostItemResponse> {
    return PostItemResponseSchema.parse(await this.request("POST", "/v1/items", input));
  }

  async memory(): Promise<MemoryState> {
    return MemoryStateSchema.parse(await this.request("GET", "/v1/memory"));
  }

  async putBrief(input: PutBriefRequest): Promise<PutBriefResponse> {
    return PutBriefResponseSchema.parse(await this.request("PUT", "/v1/memory/brief", input));
  }

  async putDecision(input: PutDecisionRequest): Promise<PutDecisionResponse> {
    return PutDecisionResponseSchema.parse(await this.request("POST", "/v1/memory/decisions", input));
  }

  async decisionHistory(id: string): Promise<DecisionHistory> {
    return DecisionHistorySchema.parse(await this.request("GET", `/v1/memory/decisions/${encodeURIComponent(id)}`));
  }

  async planning(): Promise<PlanningView> {
    return PlanningViewSchema.parse(await this.request("GET", "/v1/planning"));
  }

  async planningOp(input: PlanningOpRequest): Promise<PlanningOpResponse> {
    return PlanningOpResponseSchema.parse(await this.request("POST", "/v1/planning/ops", input));
  }

  /** Local daemon only: runs `hivelink check` in this client's workspace and returns the report. */
  async localCheck(input: { report?: boolean; strict?: boolean; component?: string } = {}): Promise<Record<string, unknown>> {
    return (await this.request("POST", "/local/check", input)) as Record<string, unknown>;
  }

  /** Local daemon only: reports this workspace's branch and commit (and a validation result) to the room. */
  async localBranchReport(input: { taskId?: string; component?: string; validation?: { kind: string; status: "pass" | "fail"; summary: string } } = {}): Promise<Record<string, unknown>> {
    return (await this.request("POST", "/local/branch", input)) as Record<string, unknown>;
  }

  async heartbeat(status?: string): Promise<{ revision: number }> {
    const body = (await this.request("POST", "/v1/heartbeat", status ? { status } : {})) as { revision?: unknown };
    return { revision: typeof body.revision === "number" ? body.revision : 0 };
  }

  async list(query: { sinceRevision?: number; limit?: number; kind?: ItemKind } = {}): Promise<ListItemsResponse> {
    const qs = new URLSearchParams();
    if (query.sinceRevision !== undefined) qs.set("sinceRevision", String(query.sinceRevision));
    if (query.limit !== undefined) qs.set("limit", String(query.limit));
    if (query.kind) qs.set("kind", query.kind);
    const suffix = qs.size ? `?${qs.toString()}` : "";
    return ListItemsResponseSchema.parse(await this.request("GET", `/v1/items${suffix}`));
  }
}
