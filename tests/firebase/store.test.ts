import { describe, expect, it } from "vitest";
import { FirebaseStore } from "@hivelink/server";
import { storeContract } from "../store-contract.js";
import { emulatorEnv } from "./env.js";

const env = emulatorEnv();
const make = () => new FirebaseStore({ projectId: env.projectId, databaseURL: env.databaseURL });

storeContract("firebase (emulator)", make, async (s) => {
  await s.close();
  return make();
});

describe("Firebase security rules", () => {
  it("deny direct client access to Firestore", async () => {
    const res = await fetch(`http://${env.firestoreHost}/v1/projects/${env.projectId}/databases/(default)/documents/rooms`);
    expect(res.status).toBe(403);
    const write = await fetch(`http://${env.firestoreHost}/v1/projects/${env.projectId}/databases/(default)/documents/rooms?documentId=evil`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { name: { stringValue: "x" } } }),
    });
    expect(write.status).toBe(403);
  });

  it("deny direct client access to the Realtime Database", async () => {
    const res = await fetch(`http://${env.databaseHost}/presence.json?ns=demo-hivelink-default-rtdb`);
    expect([401, 403]).toContain(res.status);
    const write = await fetch(`http://${env.databaseHost}/presence/x.json?ns=demo-hivelink-default-rtdb`, { method: "PUT", body: "{}" });
    expect([401, 403]).toContain(write.status);
  });
});

describe("Firebase usage counters", () => {
  it("count operations so development runs can be measured", async () => {
    const s = make();
    const roomId = `room_usage_${Date.now()}`;
    await s.createRoom({ roomId, name: "U", owner: { uid: "ada", displayName: "Ada" }, now: new Date() });
    await s.postItem(roomId, { memberId: "ada", displayName: "Ada", sessionId: "s" }, { requestId: "req-usage-001", kind: "message", body: "x" }, new Date());
    await s.setPresence(roomId, "s", { lastSeenMs: 1, connected: true });
    expect(s.usage.firestoreTransactions).toBe(2);
    expect(s.usage.firestoreWrites).toBeGreaterThanOrEqual(6);
    expect(s.usage.rtdbWrites).toBe(1);
    await s.close();
  });
});
