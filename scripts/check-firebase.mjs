// Read-only checks of the configured Firebase project (config/firebase.public.json).
// Creates nothing: asks whether Google sign-in is enabled and whether Firestore answers.
import { readFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(new URL("../config/firebase.public.json", import.meta.url), "utf8"));
const a = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${cfg.apiKey}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ providerId: "google.com", continueUri: "http://localhost" }),
});
const ab = await a.json();
console.log("Google sign-in:", ab.authUri ? "ENABLED" : `NOT READY (${ab.error?.message ?? a.status})`);

const f = await fetch(`https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents/joinCodes/check`);
const fb = await f.json().catch(() => ({}));
const msg = fb.error?.message ?? "";
const verdict =
  f.status === 403 && /insufficient permissions/i.test(msg)
    ? "READY (rules active: signed-out access denied, as intended)"
    : f.status === 404 && /database/i.test(msg)
      ? "NOT READY (database not created)"
      : `UNEXPECTED (${f.status} ${msg})`;
console.log("Firestore:", verdict);
for (const d of fb.error?.details ?? []) if (d.reason) console.log("  detail:", d.reason, JSON.stringify(d.metadata ?? {}));
