// Production preflight for host mode with Google sign-in. Uses this machine's own
// sign-in (credentials.json). Prints results only, never tokens. Writes nothing
// to Firebase: it reads one random, non-existent registry entry.
import { randomBytes } from "node:crypto";
import { CredentialStore, Registry, freshIdToken, hivelinkHome, loadPublicFirebase } from "../packages/local-daemon/dist/index.js";
import { FirebaseIdentityVerifier } from "../apps/server/dist/index.js";

const fb = loadPublicFirebase();
if (!fb) throw new Error("config/firebase.public.json is missing");
const creds = new CredentialStore(hivelinkHome());
if (!creds.googleProfile()) throw new Error("Not signed in. Run: hivelink login");
const idToken = await freshIdToken("registry:google", creds);
console.log("1. Fresh Google ID token from refresh token:", idToken ? "OK" : "FAILED");

const verifier = new FirebaseIdentityVerifier({ projectId: fb.projectId, apiKey: fb.apiKey });
const user = await verifier.verify(idToken);
console.log("2. Host-side verification without admin keys:", user ? `OK (uid ${user.uid.slice(0, 6)}..., name ${user.displayName})` : "FAILED");
await verifier.close();

const reg = new Registry(fb, () => Promise.resolve(idToken));
try {
  const r = await reg.lookupJoinCode(randomBytes(32).toString("hex"));
  console.log("3. Registry read as signed-in user:", r === undefined ? "OK (rules allow reading by exact path)" : "UNEXPECTED (found an entry)");
} catch (e) {
  console.log("3. Registry read as signed-in user: FAILED", e.message);
}
