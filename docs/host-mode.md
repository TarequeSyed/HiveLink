# Host mode: your laptop is the team's server

One person, the **host**, runs the HiveLink server on their laptop. Teammates anywhere join over the internet through a tunnel. Room data stays on the host's laptop.

Tested: on Windows with a real Cloudflare quick tunnel and a second Windows laptop in another location, with real Google sign-in (2026-12-12; see `docs/PROGRESS.md`). macOS and Linux run in CI only (see `docs/STATUS.md`).

## 1. On every laptop (one time)

Install **Git**, **Node.js 22 or newer**, and **Antigravity**. Then:

```sh
npm install -g hivelink
hivelink --version
hivelink login            # Google sign-in in the browser
hivelink setup antigravity
```

`setup antigravity` adds one `hivelink` entry to Antigravity's MCP settings (writing a backup first) and installs the HiveLink plugin. Reload the Antigravity windows afterwards.

Want to see it work first, with no team? Run `hivelink demo`. It takes about 15 seconds and needs only Git.

## 2. Host

1. Install a tunnel client. Cloudflare needs no account:
   ```powershell
   winget install --id Cloudflare.cloudflared     # macOS: brew install cloudflared
   ```
   Open a new terminal afterwards, so `cloudflared` is on the PATH.
2. In your project folder:
   ```sh
   hivelink host --room "My Project" --tunnel cloudflare
   ```
   Add `--no-repo` if the folder is not a Git repository. Each folder holds one room: to host a different room, use a different folder.
3. It prints a join link such as `https://something.trycloudflare.com/join#ABCDE-FGHJK`. Send it to your teammates. The code expires after 4 hours and allows 10 joins.
4. **Keep this window open and the laptop awake.**
5. Open the dashboard in a second terminal: `hivelink dashboard`.

## 3. Teammate

In your clone of the same project:
```sh
hivelink join "https://something.trycloudflare.com/join#ABCDE-FGHJK"
hivelink status
```
With Google sign-in, joining with just the code (`hivelink join ABCDE-FGHJK`) also works, once the owner has published the Firestore rules.

## 4. Try it in Antigravity

Approve the HiveLink tools when Antigravity asks.
- Host: `Using HiveLink, propose a User contract with userId (string), email and role (admin | student | teacher), produced by api and consumed by web.`
- Teammate: `Using HiveLink, list the contracts under review and acknowledge the User contract for web.`
- Host: approve it in the dashboard (Contracts tab), then: `Create a HiveLink task "Users API" that builds on the approved User contract, and claim it.`

## If something changes

| Situation | What to do |
|---|---|
| The host's window closes or the laptop restarts | Run `hivelink host --tunnel cloudflare` again in the same folder, without `--room`. The room and its history are kept. |
| The tunnel URL changed (Cloudflare gives a new one each start) | Teammates run `hivelink reconnect`, or `hivelink reconnect --server "<new link>"`. HiveLink checks it is the same server before sending any credentials. |
| "Another HiveLink server (pid …) is using …" | An old host is still running. Close it, or wait about 20 seconds after a crash. |
| A new teammate | `hivelink invite`, then send the printed link. |
| Leave or come back | `hivelink leave`; to come back, a new invite and `hivelink join`. |
| Check the connection | `hivelink status`, `hivelink daemon status`. |

## Good to know
- **Where data lives:** only on the host's laptop (`~/.hivelink/host`). Handover to another teammate and encrypted backup are planned, not built.
- **When the host is offline:** teammates' agents keep their last data and cannot send anything until the host is back.
- **What is shared:** the tunnel provider can see the traffic. Don't put passwords or keys in shared messages; HiveLink also redacts common secret formats.

## Undo everything
```sh
hivelink setup antigravity --remove
hivelink daemon stop
npm uninstall -g hivelink
# optional: delete ~/.hivelink (credentials and host data)
```
