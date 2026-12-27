export const CLOUD_PREFIX = "cloud:";

export function isCloudPath(p: string): boolean {
  return p.startsWith(CLOUD_PREFIX);
}

export function formatCloudPath(connId: string, remotePath: string): string {
  const clean = remotePath.startsWith("/") ? remotePath : `/${remotePath}`;
  return `${CLOUD_PREFIX}${encodeURIComponent(connId)}${clean}`;
}

export function parseCloudPath(uri: string): { connId: string; remotePath: string } | null {
  if (!uri.startsWith(CLOUD_PREFIX)) return null;
  const rest = uri.slice(CLOUD_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash === -1) {
    return { connId: decodeURIComponent(rest), remotePath: "/" };
  }
  return {
    connId: decodeURIComponent(rest.slice(0, slash)),
    remotePath: rest.slice(slash) || "/",
  };
}
