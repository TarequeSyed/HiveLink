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
