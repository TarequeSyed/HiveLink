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

// ---- planning (Phase 4) ----
export type Verdict = "support" | "object" | "question" | "alternative";
export interface Review { author: Author; verdict: Verdict; comment: string; round: number; at: string }
export interface DecisionRecord { by: Author; outcome: "approved" | "rejected"; rationale: string; at: string }
export interface Proposal { id: string; version: number; title: string; body: string; alternatives: string[]; affects: string[]; status: "open" | "escalated" | "approved" | "rejected" | "withdrawn"; round: number; reviews: Review[]; author: Author; decision?: DecisionRecord; createdAt: string; updatedAt: string }
export interface ContractChange { path: string; change: string; breaking: boolean }
export interface ContractVersion { version: number; status: "review" | "approved" | "superseded" | "rejected"; summary: string; spec: unknown; producers: string[]; consumers: string[]; changes: ContractChange[]; breaking: boolean; baseVersion: number; author: Author; reviews: Review[]; acks: { component: string; by: Author; at: string }[]; decision?: DecisionRecord; createdAt: string }
export interface Contract { id: string; name: string; kind: "http" | "type" | "enum" | "other"; versions: ContractVersion[] }
export type TaskStatus = "proposed" | "ready" | "claimed" | "in_progress" | "blocked" | "submitted" | "validated" | "completed" | "cancelled";
export interface Task { id: string; version: number; title: string; description: string; component?: string; scope: string[]; deliverables: string[]; acceptance: string[]; dependsOn: string[]; requiredContracts: string[]; requiredProposals: string[]; planningOnly: boolean; status: TaskStatus; claim?: { by: Author; leaseExpiresAt: string; claimedAt: string }; notes: { by: Author; kind: string; text: string; at: string }[]; evidence: string[]; author: Author; createdAt: string; updatedAt: string }
export interface Reservation { resource: string; by: Author; taskId?: string; expiresAt: string; at: string }
export interface CheckRecord { by: Author; component?: string; commit?: string; summary: string; results: { contract: string; status: "pass" | "fail" | "unverified"; errors: number; warnings: number }[]; at: string }
export interface BranchRecord { by: Author; branch: string; commit: string; taskId?: string; component?: string; pushed: boolean; validations: { kind: string; status: "pass" | "fail"; summary: string; at: string }[]; at: string }
export type FindingKind = "unreachable_ref" | "textual_conflict" | "integration_type_error" | "branch_type_error" | "contract_violation" | "command_failed" | "cleanup_failed";
export interface IntegrationRecord { runId: string; by: Author; status: "pass" | "fail" | "conflict" | "error"; base: { ref: string; sha: string }; branches: { ref: string; sha: string; taskId?: string }[]; mergedSha?: string; userTreeUnchanged?: boolean; steps: { name: string; status: "pass" | "fail" | "skipped" | "error"; ms: number; detail?: string }[]; findings: { kind: FindingKind; message: string; files?: string[]; branch?: string }[]; summary: string; at: string }
export interface Planning { revision: number; branches: BranchRecord[]; integrations: IntegrationRecord[]; proposals: Proposal[]; contracts: Contract[]; tasks: Task[]; reservations: Reservation[]; checks: CheckRecord[]; readiness: Record<string, { ready: boolean; missing: string[] }> }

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
