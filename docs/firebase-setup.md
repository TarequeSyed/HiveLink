# Firebase setup (one time, by the HiveLink project owner)

HiveLink uses Firebase only for **Google sign-in** and a tiny **host registry** (which server a join code belongs to, and the host's current address). Room data stays on the host's laptop. You do **not** need admin or service-account keys, the Blaze plan, or Firebase Hosting.

1. Go to <https://console.firebase.google.com>, click **Add project**, name it (for example `hivelink`). Google Analytics can be off. The free **Spark** plan is enough.
2. **Build > Authentication > Get started > Sign-in method > Google > Enable**, pick a support email, **Save**.
3. **Authentication > Settings > Authorized domains**: check that `localhost` is listed (it is by default). The CLI's sign-in page runs on `localhost`.
4. **Build > Firestore Database > Create database**: choose **Production mode** and a location near you, then **Enable**.
5. **Firestore > Rules**: replace everything with the contents of `firebase/firestore.rules` from this repository, then **Publish**.
6. **Project settings (gear) > General > Your apps > Web (`</>`)**: register an app (any nickname, no Hosting) and copy the `firebaseConfig` object.

Put these three values into `config/firebase.public.json` (they are public identifiers, not secrets):

```json
{ "apiKey": "AIza...", "authDomain": "your-project.firebaseapp.com", "projectId": "your-project" }
```

Everyone using this copy of HiveLink then signs in with `hivelink login`.

**Never** paste a service-account JSON or private key into the repository or into chat. HiveLink does not use one.

## What the rules allow (anti-spam)
The web API key is public by design. The rules decide what anyone holding it can do:
- **Only Google sign-ins can write.** Anonymous and email accounts are refused.
- **Writes are limited to the registry:**
  - your own `hosts/<you>/servers/<server>` entry: `url` (http(s), at most 300 characters) and `updatedAt` (an ISO time);
  - join codes you create: exactly `serverId`, `roomId`, `hostUid` (must be you) and `expiresAt`, each checked for format and size.
- **Everything else is denied,** and nothing can be listed. Room data never goes to Firebase.
- **Rate limit:** each account can make **20 registry writes per rolling hour**. Starting a host uses 2, and each invite uses 1.
  - Every write must spend one unit from the account's own counter (`quotas/<uid>`) in the same atomic commit, so batching can't bypass it.
  - After 20 writes, further writes are refused until the hour has passed. HiveLink shows a clear message; the host keeps working, and the full join link still works.
  - To change the limit, edit `writesPerWindow()` and `windowLength()` in the rules and `REGISTRY_WRITES_PER_WINDOW` and `REGISTRY_WINDOW_MS` in `packages/local-daemon/src/registry.ts`.
- **Not covered by rules: Google sign-ups themselves.** Firebase Auth handles them, and limiting them needs Identity Platform blocking functions (Blaze plan). On the free Spark plan, abuse can only hit free quotas; it can't create a bill.

**Order when updating:** publish a HiveLink release with the matching client (0.1.1 or later) before publishing these rules. Older clients still host fine, but they can no longer publish join codes, so teammates must use the full join link.

Recommended extras:
- In Google Cloud Console, go to **APIs & Services > Credentials**, edit the browser key and restrict it to the Identity Toolkit API, Token Service API and Cloud Firestore API.
- In **Authentication > Sign-in method**, keep only Google enabled.
