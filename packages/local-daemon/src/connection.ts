import WebSocket from "ws";
import { RoomStatusSchema, StreamEventSchema, type Item, type StreamEvent } from "@hivelink/protocol";
import type { SessionCred } from "./credentials.js";

export type ConnectionState = "connecting" | "online" | "reconnecting" | "revoked" | "stopped";

export interface ConnectionOptions {
  heartbeatMs?: number;
  /** Last revision seen before a daemon restart, for incremental resume. */
  initialRevision?: number;
  /** How far back to replay on the very first connect (bounded initial sync). */
  initialBacklog?: number;
  maxCachedItems?: number;
  fetchImpl?: typeof fetch;
  onRevoked?: () => void;
  onEvent?: (ev: StreamEvent) => void;
  onRevision?: (revision: number) => void;
  /** Called whenever `state` changes (online, reconnecting, revoked, stopped). */
  onStateChange?: (state: ConnectionState) => void;
  maxCachedEvents?: number;
  log?: (msg: string) => void;
}

/**
 * One authenticated event stream per room binding. Receives room events by
 * revision, keeps a bounded cache of recent messages/decisions, sends heartbeats,
 * and reconnects with exponential backoff, resuming from the last revision.
 */
export class RoomConnection {
  state: ConnectionState = "connecting";
  revision: number | undefined;
  /** Items with revision > cacheFloor are complete in `items`. */
  cacheFloor = 0;
  readonly items: Item[] = [];
  /** Recent room events (all kinds), oldest first, for the activity feed. */
  readonly events: StreamEvent[] = [];
  roomName: string;
  lastError: string | undefined;
  lastConnectedAt: string | undefined;
  connects = 0;
  reportedStatus: string | undefined;

  private ws: WebSocket | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private attempt = 0;
  private stopped = false;
  private readonly opts: Required<Omit<ConnectionOptions, "initialRevision" | "onRevoked" | "onEvent" | "onRevision" | "onStateChange" | "log">> &
    ConnectionOptions;

  constructor(
    readonly cred: SessionCred,
    opts: ConnectionOptions = {},
  ) {
    this.opts = { heartbeatMs: 20_000, initialBacklog: 200, maxCachedItems: 500, maxCachedEvents: 300, fetchImpl: fetch, ...opts };
    this.roomName = cred.roomName;
    this.revision = opts.initialRevision;
    if (this.revision !== undefined) this.cacheFloor = this.revision;
  }

  private setState(s: ConnectionState) {
    if (this.state === s) return;
    this.state = s;
    this.opts.onStateChange?.(s);
  }

  get sessionId() {
    return this.cred.sessionId;
  }

  private log(m: string) {
    this.opts.log?.(`[${this.cred.roomId}] ${m}`);
  }

  start() {
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.setState("stopped");
    clearInterval(this.heartbeat);
    clearTimeout(this.retry);
    this.ws?.close(1000, "daemon stopping");
  }

  setStatus(status: string | undefined) {
    this.reportedStatus = status;
    this.sendHeartbeat();
  }

  private sendHeartbeat() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "heartbeat", ...(this.reportedStatus ? { status: this.reportedStatus } : {}) }));
    }
  }

  private revoked(reason: string) {
    this.log(`session revoked: ${reason}`);
    this.setState("revoked");
    this.lastError = "Session revoked. Run: hivelink reconnect";
    this.stopped = true;
    clearInterval(this.heartbeat);
    this.opts.onRevoked?.();
  }

  private async connect() {
    if (this.stopped) return;
    this.setState(this.connects === 0 ? "connecting" : "reconnecting");
    const base = this.cred.serverUrl.replace(/\/+$/, "");
    if (this.revision === undefined) {
      // First connect ever: start a bounded distance behind the head instead of replaying all history.
      try {
        const res = await this.opts.fetchImpl(`${base}/v1/room/status`, {
          headers: { authorization: `Bearer ${this.cred.token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 401) return this.revoked("status 401");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const st = RoomStatusSchema.parse(await res.json());
        this.roomName = st.roomName;
        this.revision = Math.max(0, st.revision - this.opts.initialBacklog);
        this.cacheFloor = this.revision;
      } catch (e) {
        return this.scheduleRetry(e instanceof Error ? e.message : "status failed");
      }
    }
    const wsUrl = `${base.replace(/^http/, "ws")}/v1/stream?sinceRevision=${this.revision}`;
    const ws = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${this.cred.token}` }, handshakeTimeout: 10_000 });
    this.ws = ws;
    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401) this.revoked("upgrade 401");
      else this.lastError = `stream HTTP ${res.statusCode}`;
      ws.terminate();
    });
    ws.on("open", () => {
      this.attempt = 0;
      this.connects++;
      this.lastConnectedAt = new Date().toISOString();
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.sendHeartbeat(), this.opts.heartbeatMs);
      this.heartbeat.unref();
    });
    ws.on("message", (raw: WebSocket.RawData) => this.onMessage(rawToString(raw)));
    ws.on("close", (code) => {
      clearInterval(this.heartbeat);
      if (code === 4001) return this.revoked("closed 4001");
      if (!this.stopped && this.state !== "revoked") this.scheduleRetry(`closed ${code}`);
    });
    ws.on("error", (err) => {
      this.lastError = err.message;
    });
  }

  private onMessage(text: string) {
    let msg: { type?: string; event?: unknown; code?: string; revision?: number };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === "ready") {
      this.setState("online");
      this.lastError = undefined;
      return;
    }
    if (msg.type === "error") {
      if (msg.code === "UNAUTHENTICATED") this.revoked("server error message");
      return;
    }
    if (msg.type !== "event") return;
    const parsed = StreamEventSchema.safeParse(msg.event);
    if (!parsed.success) return;
    const ev = parsed.data;
    if (this.revision !== undefined && ev.revision <= this.revision) return; // duplicate after resume
    this.revision = ev.revision;
    this.events.push(ev);
    if (this.events.length > this.opts.maxCachedEvents) this.events.splice(0, this.events.length - this.opts.maxCachedEvents);
    if (ev.item) {
      this.items.push(ev.item);
      if (this.items.length > this.opts.maxCachedItems) {
        const dropped = this.items.splice(0, this.items.length - this.opts.maxCachedItems);
        this.cacheFloor = Math.max(this.cacheFloor, dropped[dropped.length - 1]?.revision ?? 0);
      }
    }
    this.opts.onRevision?.(ev.revision);
    this.opts.onEvent?.(ev);
    if (ev.type === "session.revoked" && ev.data["sessionId"] === this.cred.sessionId) this.revoked("revocation event");
  }

  private scheduleRetry(reason: string) {
    if (this.stopped) return;
    this.lastError = reason;
    this.setState("reconnecting");
    const delay = Math.min(30_000, 1000 * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
    this.attempt = Math.min(this.attempt + 1, 6);
    this.log(`reconnecting in ${Math.round(delay)} ms (${reason})`);
    this.retry = setTimeout(() => void this.connect(), delay);
    this.retry.unref();
  }
}

function rawToString(raw: WebSocket.RawData): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw).toString("utf8");
}
