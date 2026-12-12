import { spawn, type ChildProcess } from "node:child_process";

export type TunnelKind = "cloudflare" | "ngrok";

const BIN: Record<TunnelKind, string> = { cloudflare: "cloudflared", ngrok: "ngrok" };

export const INSTALL_HELP: Record<TunnelKind, string> = {
  cloudflare: "Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ (Windows: winget install --id Cloudflare.cloudflared)",
  ngrok: "Install ngrok and add your free authtoken: https://ngrok.com/download (then: ngrok config add-authtoken <token>)",
};

/** Extracts the public HTTPS URL from a tunnel client's output line. */
export function extractTunnelUrl(kind: TunnelKind, line: string): string | undefined {
  if (kind === "cloudflare") return /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(line)?.[0];
  // ngrok v3 JSON logs: {"msg":"started tunnel",...,"url":"https://abc.ngrok-free.app"}
  const m = /"url":"(https:\/\/[^"]+)"/.exec(line);
  return m?.[1];
}

export function tunnelArgs(kind: TunnelKind, port: number): string[] {
  return kind === "cloudflare"
    ? ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`]
    : ["http", `127.0.0.1:${port}`, "--log", "stdout", "--log-format", "json"];
}

export interface Tunnel {
  url: string;
  stop(): void;
  child: ChildProcess;
}

/**
 * Starts a tunnel client that forwards a public HTTPS URL to the local server.
 * Only called when the host explicitly asks for a tunnel. `bin` and `args` are overridable for tests.
 */
export function startTunnel(kind: TunnelKind, port: number, opts: { bin?: string; args?: string[]; timeoutMs?: number } = {}): Promise<Tunnel> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.bin ?? BIN[kind], opts.args ?? tunnelArgs(kind, port), { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let done = false;
    let tail = "";
    const timer = setTimeout(() => finish(new Error(`${BIN[kind]} did not report a public URL within ${(opts.timeoutMs ?? 30_000) / 1000}s. Last output: ${tail.slice(-300)}`)), opts.timeoutMs ?? 30_000);
    const finish = (err?: Error, url?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err || !url) {
        child.kill();
        reject(err ?? new Error("tunnel failed"));
      } else resolve({ url, child, stop: () => child.kill() });
    };
    const onData = (b: Buffer) => {
      const text = b.toString("utf8");
      tail = (tail + text).slice(-2000);
      for (const line of text.split(/\r?\n/)) {
        const url = extractTunnelUrl(kind, line);
        if (url) return finish(undefined, url);
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (e: NodeJS.ErrnoException) => finish(e.code === "ENOENT" ? new Error(`${BIN[kind]} is not installed. ${INSTALL_HELP[kind]}`) : e));
    child.on("exit", (code) => finish(new Error(`${BIN[kind]} exited (code ${code}) before reporting a URL. ${tail.slice(-300)}`)));
  });
}
