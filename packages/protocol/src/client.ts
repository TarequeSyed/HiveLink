import {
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

  private async request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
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
        throw new HiveLinkError(parsed.data.code, parsed.data.message, parsed.data.revision);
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
