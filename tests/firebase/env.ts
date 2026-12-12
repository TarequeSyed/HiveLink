import { createServer } from "node:net";

/** Fails fast if not running under `firebase emulators:exec`. Never runs against production. */
export function emulatorEnv() {
  const fs = process.env["FIRESTORE_EMULATOR_HOST"];
  const auth = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
  const db = process.env["FIREBASE_DATABASE_EMULATOR_HOST"];
  if (!fs || !auth || !db) throw new Error("Firebase emulator variables are not set; run: npm run test:firebase");
  return {
    projectId: "demo-hivelink",
    databaseURL: "https://demo-hivelink-default-rtdb.firebaseio.com",
    firestoreHost: fs,
    authHost: auth,
    databaseHost: db,
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}
