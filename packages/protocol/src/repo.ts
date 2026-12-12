/**
 * Repository identity. Remote URLs are normalized to `host/path` (lowercase,
 * no protocol, no credentials, no `.git`), so that SSH and HTTPS clones of the
 * same repository compare equal and credentials embedded in a remote URL are
 * never sent to the server.
 */
export function normalizeRemote(remote: string): string | undefined {
  const raw = remote.trim();
  if (!raw) return undefined;
  let host: string;
  let path: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(raw); // git@github.com:org/repo.git
  if (scp?.[1] && scp[2] && !raw.includes("://")) {
    host = scp[1];
    path = scp[2];
  } else {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return undefined;
    }
    if (!url.hostname) return undefined;
    host = url.port ? `${url.hostname}:${url.port}` : url.hostname;
    path = url.pathname;
  }
  const cleanPath = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  if (!cleanPath) return undefined;
  return `${host}/${cleanPath}`.toLowerCase();
}

/** True if a string looks like it still carries credentials (`user:pass@` or a token). */
export function remoteHasCredentials(remote: string): boolean {
  return /:\/\/[^/@\s]+:[^/@\s]*@/.test(remote) || /:\/\/[^/@\s]{20,}@/.test(remote);
}
