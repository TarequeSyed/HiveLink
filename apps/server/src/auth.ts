import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Identity } from "@hivelink/protocol";

export const DevTokenFileSchema = z.object({
  rooms: z.array(z.object({ roomId: z.string().min(1), name: z.string().min(1) })).min(1),
  sessions: z
    .array(
      z.object({
        token: z.string().min(16),
        roomId: z.string().min(1),
        memberId: z.string().min(1),
        displayName: z.string().min(1),
        sessionId: z.string().min(1),
      }),
    )
    .min(1),
});
export type DevTokenFile = z.infer<typeof DevTokenFileSchema>;

export interface Principal extends Identity {
  roomId: string;
  roomName: string;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Phase 1 credential registry. Only SHA-256 hashes of tokens are kept in
 * memory. Phase 2 replaces this with Firebase-backed scoped credentials.
 */
export class TokenRegistry {
  private readonly byHash = new Map<string, Principal>();

  constructor(file: DevTokenFile) {
    const rooms = new Map(file.rooms.map((r) => [r.roomId, r.name]));
    for (const s of file.sessions) {
      const roomName = rooms.get(s.roomId);
      if (roomName === undefined) throw new Error(`Session references unknown room ${s.roomId}`);
      this.byHash.set(hashToken(s.token), {
        roomId: s.roomId,
        roomName,
        memberId: s.memberId,
        displayName: s.displayName,
        sessionId: s.sessionId,
      });
    }
  }

  authenticate(token: string): Principal | undefined {
    return this.byHash.get(hashToken(token));
  }
}

/** Generates a fresh dev credential file with random tokens (never committed). */
export function generateDevTokenFile(): DevTokenFile {
  const tok = () => `hl_${randomBytes(24).toString("base64url")}`;
  return {
    rooms: [
      { roomId: "room-alpha", name: "Alpha Project" },
      { roomId: "room-beta", name: "Beta Project" },
    ],
    sessions: [
      { token: tok(), roomId: "room-alpha", memberId: "member-ada", displayName: "Ada (frontend)", sessionId: "sess-ada-1" },
      { token: tok(), roomId: "room-alpha", memberId: "member-bo", displayName: "Bo (backend)", sessionId: "sess-bo-1" },
      { token: tok(), roomId: "room-beta", memberId: "member-cy", displayName: "Cy (other room)", sessionId: "sess-cy-1" },
    ],
  };
}
