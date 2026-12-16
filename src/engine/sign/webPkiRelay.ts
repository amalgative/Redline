/**
 * SSRF-guarded URL validation and stateless PKI CORS relay URL builder for web
 * TSA, OCSP, CRL, and AIA caIssuers requests.
 */

export type PkiRelayKind = "tsa" | "ocsp" | "crl" | "aia";

function isPrivateOrLocalIPv4(hostname: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!m) return false;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (octets.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrLocalIPv6(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare.includes(":")) return false;
  if (bare === "::" || bare === "::1") return true;
  if (bare.startsWith("::ffff:")) {
    const v4 = bare.slice("::ffff:".length);
    if (isPrivateOrLocalIPv4(v4)) return true;
  }
  const firstHextet = bare.split(":")[0];
  const val = Number.parseInt(firstHextet || "0", 16);
  // fc00::/7 (Unique Local) and fe80::/10 (Link-Local)
  if ((val & 0xfe00) === 0xfc00) return true;
  if ((val & 0xffc0) === 0xfe80) return true;
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (!lower) return true;
  if (lower === "localhost" || lower.endsWith(".localhost")) return true;
  if (lower.endsWith(".local") || lower.endsWith(".internal")) return true;
  // Also reject single-integer or hex host forms sometimes accepted by URL parsers (e.g., 0x7f000001, 2130706433)
  if (/^\d+$/.test(lower) || /^0x[0-9a-f]+$/i.test(lower)) return true;
  if (isPrivateOrLocalIPv4(lower)) return true;
  if (isPrivateOrLocalIPv6(lower)) return true;
  return false;
}

/** Validate a PKI target URL (`http:`/`https:`, public host, no embedded credentials). */
export function validatePkiTargetUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error("PKI URL is empty.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid PKI URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported PKI URL scheme “${parsed.protocol}” — only http/https are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("PKI URL must not embed credentials.");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`Refusing private or local PKI target host “${parsed.hostname}”.`);
  }
  return parsed;
}

/**
 * Resolve the request URL for a browser PKI fetch. When `relayUrl` is configured,
 * routes through `<relayUrl>/<kind>?target=<encoded-target>`.
 */
export function pkiRelayEndpoint(
  relayUrl: string | undefined,
  kind: PkiRelayKind,
  targetUrl: string,
): string {
  const validated = validatePkiTargetUrl(targetUrl);
  const relay = relayUrl?.trim();
  if (!relay) return validated.toString();
  const base = new URL(relay);
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new Error(`Unsupported PKI relay scheme “${base.protocol}”.`);
  }
  return `${relay.replace(/\/+$/, "")}/${kind}?target=${encodeURIComponent(validated.toString())}`;
}
