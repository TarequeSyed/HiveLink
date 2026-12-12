// Starts the HiveLink server against locally running Firebase emulators
// (npm run emulators). Development only; values are the emulator defaults.
import { spawn } from "node:child_process";

const env = {
  ...process.env,
  HIVELINK_FIREBASE_PROJECT_ID: process.env.HIVELINK_FIREBASE_PROJECT_ID ?? "demo-hivelink",
  HIVELINK_FIREBASE_DATABASE_URL: process.env.HIVELINK_FIREBASE_DATABASE_URL ?? "https://demo-hivelink-default-rtdb.firebaseio.com",
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099",
  FIREBASE_DATABASE_EMULATOR_HOST: process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? "127.0.0.1:9000",
};
const child = spawn(process.execPath, ["apps/server/dist/bin.js"], { env, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));