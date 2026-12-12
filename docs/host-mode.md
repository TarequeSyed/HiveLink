# Connect Antigravity on two laptops (host mode)

One person, the **host**, runs the HiveLink server on their laptop. Teammates anywhere join over the internet through a tunnel. Tested on Windows with automated tests that simulate the tunnel. The real Cloudflare or ngrok tunnel and a real second laptop have **not** been tested yet.

## 1. On every laptop (one time)

1. Install **Git**, **Node.js 22 or newer**, and **Antigravity**.
2. Get the HiveLink code. It has not been published or pushed anywhere yet, so copy the `HiveLink` folder to the other laptop (for example as a zip, without `node_modules`). Or push it yourself to a private Git repository and clone it.
3. Build it:

   ```powershell
   cd <path>\HiveLink
   npm install
   npm run build
   ```

4. Make a `hivelink` command for the current terminal:

   ```powershell
   # Windows PowerShell (add it to your $PROFILE to keep it)
   function hivelink { node "<path>\HiveLink\apps\cli\dist\bin.js" @args }
   ```

   ```bash
   # macOS / Linux (untested)
   alias hivelink='node <path>/HiveLink/apps/cli/dist/bin.js'
   ```

5. Have a clone of **your hackathon project's** Git repository, the same repository on both laptops (HTTPS or SSH clones both work).

## 2. Host

1. Install a tunnel client. Cloudflare needs no account:

   ```powershell
   winget install --id Cloudflare.cloudflared
   ```

   (Or ngrok: install it and run `ngrok config add-authtoken <token>` with a free account. It gives a fixed URL.)
2. In your project clone:

   ```powershell
   cd <your project clone>
   hivelink host --room "My Project" --name Ada --tunnel cloudflare
   ```

3. Wait until it prints:

   ```
   Public URL:  https://something.trycloudflare.com (reachable)
   Send your teammates this command ...
     hivelink join "https://something.trycloudflare.com/join#ABCDE-FGHJK" --name <their name>
   ```

4. Send that command to your teammates (chat, Discord and so on). The code expires after 4 hours and allows 10 joins. **Keep this window open and the laptop awake.**

## 3. Teammate

In your clone of the same project:

```powershell
cd <your project clone>
hivelink join "https://something.trycloudflare.com/join#ABCDE-FGHJK" --name Bo
hivelink status
```

`status` should list both people and show `online` for this machine.

## 4. Connect Antigravity (both laptops)

```powershell
hivelink setup antigravity
```

This adds one `hivelink` entry to Antigravity's MCP settings (a backup of the old file is written first) and installs the HiveLink plugin if the Antigravity CLI is present. Then **reload the Antigravity window** and open your project folder.

Try it with one short prompt on each laptop (approve the HiveLink tool when Antigravity asks):

- Host: `Using the hivelink MCP server, call publish_decision with title "IDs are strings" and body "userId is a string everywhere".`
- Teammate: `Using the hivelink MCP server, call get_project_context and list the decisions.`

The teammate's agent should list the host's decision. New conversations also receive recent shared items automatically through the plugin's hook.

## If something changes

| Situation | What to do |
|---|---|
| Host closes the window or the laptop restarts | Host runs `hivelink host --tunnel cloudflare` again in the same clone (no `--room`). The room and its history are kept. |
| The tunnel URL changed (Cloudflare gives a new one each start) | Host sends the new link. Teammates run `hivelink reconnect --server "<new link>"`. HiveLink checks that it is the same server before sending any credentials. |
| A new teammate | Host runs `hivelink invite` in another terminal and sends `hivelink join "<public url>/join#<code>"`. |
| Teammate wants to leave or come back | `hivelink leave`. To come back: a new invite, then `hivelink join`. |
| Check the connection | `hivelink status`, `hivelink daemon status`. Hook activity: `<project>\.hivelink\hook.log`. |

## Good to know

- **Where data lives:** room data is stored only on the host's laptop (`%USERPROFILE%\.hivelink\host`). Nobody else keeps a full copy yet. Handover to another teammate is planned, not built.
- **When the host is offline:** teammates' agents keep their last data and cannot send anything until the host is back.
- **What is shared:** the tunnel provider (Cloudflare or ngrok) can see the traffic. Do not put passwords or keys in shared messages (HiveLink also redacts common secret formats).
- **Identity:** at this step, a person is "whoever used a valid invite", with a display name. Verified Google sign-in is the next step.
- **Two people on one laptop:** each needs a separate `HIVELINK_HOME`. The Antigravity MCP setting is per laptop, so this is not a normal setup.

## Undo everything

```powershell
hivelink setup antigravity --remove
hivelink daemon stop
# optional: delete %USERPROFILE%\.hivelink (credentials, host data)
```

## With Google sign-in (after the owner configures Firebase)

Everyone runs `hivelink login` once (it opens the browser). The host runs `hivelink host --room "My Project" --tunnel cloudflare`, and teammates join with only the code: `hivelink join ABCDE-FGHJK`. If the host's address changes, teammates just run `hivelink reconnect`. Setup: `docs/firebase-setup.md`.

