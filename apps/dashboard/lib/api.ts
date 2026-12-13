"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// ---- types (mirror the daemon's /api; kept local so the dashboard has no server code) ----
export type Connection = "connecting" | "online" | "reconnecting" | "revoked" | "stopped";
export type Presence = "online" | "offline" | "unknown";

export interface RoomRef {
  id: string;
  roomId: string;
  roomName: string;
  serverUrl: string;
  sessionId: string;
  connection: Connection;
  revision: number | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  memoryRevision: number | null;
  lastSync: string | null;
  stale: boolean;
  roots: string[];
  publicUrl: string | null;
  isHostHere: boolean;
}
export interface Member { uid: string; displayName: string; role: "leader" | "member"; joinedAt: string }
export interface Session { sessionId: string; memberUid: string; label: string; client: string; createdAt: string; presence: Presence; lastSeen?: string; reportedStatus?: string }
export interface RoomDetail { roomId: string; name: string; repo?: { remote: string; branch?: string; commit?: string }; createdAt: string; revision: number; you: { uid: string; role: "leader" | "member" }; members: Member[]; sessions: Session[] }
export interface Overview { room: RoomDetail; fetchedAt: string; thisSessionId: string; stale: boolean }
export interface Author { memberId: string; displayName: string; sessionId: string }
export interface Brief { text: string; version: number; updatedAt: string; updatedBy: Author }
export type DecisionStatus = "active" | "superseded" | "retracted";
export interface Decision { id: string; version: number; title: string; summary: string; rationale?: string; affects: string[]; status: DecisionStatus; author: Author; createdAt: string; updatedAt: string; revision: number }
export interface MemoryView { memory: { revision: number; brief: Brief | null; decisions: Decision[] } | null; syncedAt: string | null; stale: boolean; connection: Connection }
export interface RoomEvent { revision: number; type: string; at: string; actorUid: string; actorSessionId?: string; data: Record<string, string | number | boolean>; item?: { kind: "message" | "decision"; title?: string; body: string; author: Author; decisionId?: string; decisionVersion?: number } }
export interface Activity { events: RoomEvent[]; revision: number | null; stale: boolean }
export interface Invite { inviteId: string; createdBy: string; createdAt: string; expiresAt: string; maxUses: number; uses: number; revoked: boolean }
export interface InviteCreated { inviteId: string; code: string; expiresAt: string; maxUses: number; link: string | null }

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly currentVersion?: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: init.body !== undefined ? { "content-type": "application/json" } : {},
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new ApiError(0, "DAEMON_DOWN", "The HiveLink daemon on this computer is not responding.");
  }
  const json = (await res.json().catch(() => ({}))) as { code?: string; message?: string; currentVersion?: number };
  if (!res.ok) throw new ApiError(res.status, json.code ?? "INTERNAL", json.message ?? `HTTP ${res.status}`, json.currentVersion);
  return json as T;
}

export const requestId = () => `dash-${crypto.randomUUID()}`;

/** Small data hook: loads once, reloads on demand or on an interval, keeps the last good value on errors. */
export function useResource<T>(key: string | null, load: () => Promise<T>, intervalMs?: number) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const inflight = useRef<Promise<void> | null>(null);

  const reload = useCallback(() => {
    if (!key) return Promise.resolve();
    if (inflight.current) return inflight.current;
    const p = loadRef
      .current()
      .then((d) => {
        setData(d);
        setError(undefined);
      })
      .catch((e: unknown) => setError(e instanceof ApiError ? e : new ApiError(0, "INTERNAL", String(e))))
      .finally(() => {
        setLoading(false);
        inflight.current = null;
      });
    inflight.current = p;
    return p;
  }, [key]);

  useEffect(() => {
    setData(undefined);
    setLoading(true);
    void reload();
    if (!intervalMs) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, intervalMs);
    return () => clearInterval(t);
  }, [reload, intervalMs]);

  return { data, error, loading, reload };
}

/** Subscribes to the daemon's live change stream; reconnects automatically. */
export function useLiveChanges(onChange: (c: { id: string; kind: string }) => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const [live, setLive] = useState(false);
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const open = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => setLive(true);
      es.onmessage = (m: MessageEvent<string>) => {
        try {
          cb.current(JSON.parse(m.data) as { id: string; kind: string });
        } catch {
          /* ignore malformed */
        }
      };
      es.onerror = () => {
        setLive(false);
        es?.close();
        if (!closed) retry = setTimeout(open, 2500);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, []);
  return live;
}

/** Re-renders every `ms` so relative times stay fresh. */
export function useNow(ms = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
