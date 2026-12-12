import type { PresenceState } from "@hivelink/protocol";
import type { PresenceRecord } from "./store/types.js";

/** A session with no heartbeat for this long is shown offline. Heartbeats are sent every 20 s. */
export const PRESENCE_STALE_MS = 60_000;

/**
 * Presence is derived from observed heartbeats only:
 * - online: connected and a heartbeat within PRESENCE_STALE_MS
 * - offline: explicitly disconnected, or heartbeat too old
 * - unknown: never observed
 */
export function presenceOf(record: PresenceRecord | undefined, nowMs: number, staleMs = PRESENCE_STALE_MS): PresenceState {
  if (!record) return "unknown";
  if (!record.connected) return "offline";
  return nowMs - record.lastSeenMs <= staleMs ? "online" : "offline";
}
