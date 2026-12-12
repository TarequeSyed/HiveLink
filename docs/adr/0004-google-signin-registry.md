# ADR 0004: Google sign-in, join by code, signed server identity (Phase 2b Step 2)

Status: accepted (implemented; production sign-in not yet live-tested).

1. **Sign-in.** `hivelink login` serves a one-time page on `http://localhost:<random port>` (an authorized domain in every Firebase project). The page loads the Firebase JS SDK 13.5.0 from Google's CDN and runs `signInWithPopup` with the Google provider. It posts the refresh token back to the CLI, and the CLI requires the random `state`, a localhost Host and the same origin. The CLI then confirms the refresh token with Google's token service before storing it under `google:<projectId>` in `credentials.json`. One sign-in works for every host.
2. **Host verification without admin keys.** In Google mode the host's server verifies Firebase ID tokens with the Admin SDK, initialized with the project ID only. Verification uses Google's public signing keys, so no service account is involved.
3. **Signed server identity.** Each host server has an Ed25519 key (`server-key.pem`, mode 0600). Its `serverId` is the key's fingerprint. Clients pin the `serverId` and, before sending credentials to a new address, require a signature over a random nonce (`GET /v1/identity`). This replaces the Step 1 check, which only compared a public ID and could be spoofed.
4. **Registry (Firestore, accessed with the user's own ID token).**
   - `hosts/{hostUid}/servers/{serverId}` holds `{ url, updatedAt }`. Only `hostUid` may write it.
   - `joinCodes/{sha256(code)}` holds `{ serverId, roomId, hostUid, expiresAt }`. The creator must be `hostUid`, and only the creator may update it.
   - Reads are by exact path only, by signed-in users. Listing is denied. Codes are never stored. Rules are in `firebase/firestore.rules` and tested on the emulator.
5. **Join by code.** `hivelink join <code>` hashes the code, reads `joinCodes`, reads the host-owned server entry, verifies the server's signature, then joins. The host's server still validates the code itself (expiry, uses, revocation, repository).
6. **Following a moved host.** `hivelink host` republishes its public URL on every start. `hivelink reconnect` with no arguments reads the host's entry and moves only after the signature check.
7. **Fallback.** `--auth invite` keeps the Step 1 invite-only accounts when Firebase is not configured or not wanted.
8. **Not verified yet.** The real browser popup against a production project, production ID-token verification without credentials, the page's behaviour across browsers, and a real tunnel.
