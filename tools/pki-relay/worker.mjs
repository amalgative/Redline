/**
 * Stateless CORS relay for Amalgative Redline Web PKI requests (/tsa, /ocsp, /crl, /aia).
 * Deployable directly to Cloudflare Workers with zero third-party dependencies.
 */

const ROUTES = {
  "/tsa": { method: "POST", reqCap: 64 * 1024, resCap: 512 * 1024, reqType: "application/timestamp-query" },
  "/ocsp": { method: "POST", reqCap: 64 * 1024, resCap: 512 * 1024, reqType: "application/ocsp-request" },
  "/crl": { method: "GET", reqCap: 0, resCap: 5 * 1024 * 1024, reqType: "" },
  "/aia": { method: "GET", reqCap: 0, resCap: 512 * 1024, reqType: "" },
};

function isBlockedHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("::ffff:")) return true;
    const head = Number.parseInt(host.split(":")[0] || "0", 16);
    if ((head & 0xfe00) === 0xfc00 || (head & 0xffc0) === 0xfe80) return true;
  }
  return false;
}

function parseTarget(raw) {
  if (!raw) throw new Error("Missing ?target= query parameter.");
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http/https targets are permitted.");
  }
  if (url.username || url.password) {
    throw new Error("Embedded credentials are not permitted.");
  }
  if (isBlockedHost(url.hostname)) {
    throw new Error(`Blocked private or local target host: ${url.hostname}`);
  }
  return url;
}

async function readCapped(stream, maxBytes) {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Payload exceeds ${maxBytes} byte limit.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": (env && env.ALLOWED_ORIGIN) || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    const route = ROUTES[url.pathname];
    if (!route) {
      return new Response("Not found", { status: 404, headers });
    }
    if (request.method !== route.method) {
      return new Response(`Expected ${route.method}`, { status: 405, headers });
    }

    let currentUrl;
    try {
      currentUrl = parseTarget(url.searchParams.get("target"));
    } catch (e) {
      return new Response(e instanceof Error ? e.message : String(e), { status: 400, headers });
    }

    let body = undefined;
    if (route.method === "POST") {
      try {
        body = await readCapped(request.body, route.reqCap);
      } catch (e) {
        return new Response(e instanceof Error ? e.message : String(e), { status: 413, headers });
      }
    }

    try {
      let upstream;
      for (let hop = 0; hop <= 3; hop++) {
        upstream = await fetch(currentUrl.toString(), {
          method: route.method,
          headers: route.reqType ? { "Content-Type": route.reqType } : undefined,
          body,
          redirect: "manual",
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          const loc = upstream.headers.get("location");
          if (!loc || hop === 3) {
            return new Response("Too many redirects from PKI upstream.", { status: 502, headers });
          }
          currentUrl = parseTarget(new URL(loc, currentUrl).toString());
          continue;
        }
        break;
      }

      const payload = await readCapped(upstream.body, route.resCap);
      return new Response(payload, {
        status: upstream.status,
        headers: {
          ...headers,
          "Content-Type": upstream.headers.get("content-type") || "application/octet-stream",
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return new Response(e instanceof Error ? e.message : "Upstream relay failure", { status: 502, headers });
    }
  },
};
