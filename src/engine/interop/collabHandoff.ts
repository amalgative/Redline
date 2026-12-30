export type SuiteResourceKind = "planroom" | "huddle" | "draft_space" | "sequence_room" | "sign_request" | "mail_thread" | "record_job";

export interface CollabHandoffTarget {
  kind: "planroom" | "huddle" | "sign" | "punch" | "connect";
  server: string;
  code: string;
  /** Optional resource ID carried by Server v0.2.13 `/open/resource` & `amalgative://open`. */
  resourceId?: string;
  fileId?: string;
  /** Optional 0-based page index carried by a deep link. */
  page?: number;
  /** Optional markup ID to focus and select after opening the target file. */
  markupId?: string;
  /** Optional 3D Issue Pin ID to focus in the 3D Model panel. */
  pinId?: string;
  /** Signature request ID for `/open/sign` multi-signer handoffs. */
  reqId?: string;
  /** Target signer email for `/open/sign` multi-signer handoffs. */
  signer?: string;
  /** Optional per-signer token (`srs_...`) carried on `/open/sign` server links. */
  token?: string;
  /** Optional linked Amalgative Record job ID carried on `/open/sign` handoffs. */
  recordJobId?: string;
  /** Optional linked Amalgative Record workspace ID carried on `/open/sign` handoffs. */
  recordWorkspace?: string;
  /** Optional PKI relay path/hint carried by `amalgative://connect?url=...&pki=/pki`. */
  pki?: string;
  /** Optional collaboration role hint (e.g. "view" | "markup") carried on shared web links. */
  role?: "view" | "markup";
  /** Optional human-readable document name hint for universal links. */
  doc?: string;
  /** How the handoff entered Redline when detected (`web` browser URL vs `app` protocol). */
  source?: "web" | "app";
}

const GUEST_NAME_KEY = "amed.collab.guestName.v1";

export function readSavedGuestName(): string {
  try {
    return typeof sessionStorage !== "undefined" ? (sessionStorage.getItem(GUEST_NAME_KEY) ?? "") : "";
  } catch {
    return "";
  }
}

export function saveGuestName(name: string): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    const clean = name.trim();
    if (clean) sessionStorage.setItem(GUEST_NAME_KEY, clean);
    else sessionStorage.removeItem(GUEST_NAME_KEY);
  } catch {
    /* ignore storage quota failures */
  }
}

export const DEFAULT_REDLINE_WEB_ORIGIN = "https://redline.amalgative.com";

/** Normalize URL path segments (handling `/open/planroom`, `/open/huddle/ABC-123`, `/open/punch/P-12`, `/redline/open/huddle/ABC-123`, etc.). */
function parseWebPathParts(pathname: string): { kind: CollabHandoffTarget["kind"]; trailCode?: string } | null {
  const clean = pathname.replace(/^\/+|\/+$/g, "");
  if (!clean) return null;
  const rawParts = clean.split("/").filter(Boolean);
  const lower = rawParts.map((p) => p.toLowerCase());
  const isKind = (s: string): s is CollabHandoffTarget["kind"] =>
    s === "planroom" || s === "huddle" || s === "sign" || s === "punch" || s === "connect";

  // Match /planroom[/code], /open/planroom[/code], /redline/planroom[/code], /redline/open/planroom[/code]
  if (lower.length >= 1 && lower.length <= 2 && isKind(lower[0]!)) {
    return { kind: lower[0]!, trailCode: rawParts[1] ? decodeURIComponent(rawParts[1]!) : undefined };
  }
  if (lower.length >= 2 && lower.length <= 3 && (lower[0] === "open" || lower[0] === "redline") && isKind(lower[1]!)) {
    return { kind: lower[1]!, trailCode: rawParts[2] ? decodeURIComponent(rawParts[2]!) : undefined };
  }
  if (lower.length >= 3 && lower.length <= 4 && lower[0] === "redline" && lower[1] === "open" && isKind(lower[2]!)) {
    return { kind: lower[2]!, trailCode: rawParts[3] ? decodeURIComponent(rawParts[3]!) : undefined };
  }
  return null;
}

export function buildServerResourceOpenUrl(
  server: string,
  target: { kind: SuiteResourceKind; id: string; code?: string; label?: string },
  deepLinks?: { openPath?: string; scheme?: string },
): { webOpenUrl: string; appOpenUrl: string } {
  const params = new URLSearchParams();
  params.set("kind", target.kind);
  params.set("id", target.id.trim());
  if (target.code?.trim()) params.set("code", target.code.trim());
  if (target.label?.trim()) params.set("label", target.label.trim());
  const qs = params.toString();
  const base = server.trim().replace(/\/+$/, "");
  const openPath = (deepLinks?.openPath || "/open/resource").replace(/^\/?/, "/");
  const scheme = (deepLinks?.scheme || "amalgative://open").replace(/\?.*$/, "");
  return {
    webOpenUrl: base ? `${base}${openPath}?${qs}` : "",
    appOpenUrl: `${scheme}?${qs}`,
  };
}

/**
 * Build both an HTTPS universal-link handoff URL (`https://redline.amalgative.com/open/...`)
 * and an OS custom-scheme URL (`amalgative-redline://...`) for joining a Plan Room, Huddle, or Signing Request.
 */
export function buildCollabHandoffUrls(
  target: Pick<CollabHandoffTarget, "kind" | "server" | "code" | "fileId" | "page" | "markupId" | "pinId" | "reqId" | "signer" | "role" | "doc" | "recordJobId" | "recordWorkspace">,
  webOrigin = DEFAULT_REDLINE_WEB_ORIGIN,
): { webUrl: string; appUrl: string } {
  const params = new URLSearchParams();
  if (target.server.trim()) params.set("server", target.server.trim());
  if (target.code.trim()) params.set("code", target.code.trim());
  if (target.fileId?.trim()) params.set("fileId", target.fileId.trim());
  if (target.page !== undefined && Number.isInteger(target.page) && target.page >= 0) {
    params.set("page", String(target.page + 1));
  }
  if (target.markupId?.trim()) params.set("markupId", target.markupId.trim());
  if (target.pinId?.trim()) params.set("pinId", target.pinId.trim());
  if (target.reqId?.trim()) params.set("reqId", target.reqId.trim());
  if (target.signer?.trim()) params.set("signer", target.signer.trim());
  if (target.role === "view" || target.role === "markup") params.set("role", target.role);
  if (target.doc?.trim()) params.set("doc", target.doc.trim());
  if (target.recordJobId?.trim()) params.set("recordJob", target.recordJobId.trim());
  if (target.recordWorkspace?.trim()) params.set("workspace", target.recordWorkspace.trim());
  const qs = params.toString();
  const base = webOrigin.replace(/\/+$/, "");
  return {
    webUrl: `${base}/open/${target.kind}${qs ? `?${qs}` : ""}`,
    appUrl: `amalgative-redline://${target.kind}${qs ? `?${qs}` : ""}`,
  };
}

/**
 * Parse a collaboration handoff URL generated by Amalgative Draft, Redline invites, or web links:
 *   - `amalgative-redline://planroom?server=...&code=...&fileId=...`
 *   - `https://redline.amalgative.com/open/planroom?server=...&code=...&fileId=...`
 *   - `https://redline.amalgative.com/planroom?server=...&code=...&fileId=...`
 *   - `https://open.amalgative.com/redline/open/huddle?server=...&code=...`
 *   - `https://redline.amalgative.com/?collab=planroom&server=...&code=...`
 */
export function parseCollabHandoffUrl(rawUrl: string): CollabHandoffTarget | null {
  return parseCollabHandoffUrlInner(rawUrl, 0);
}

function sanitizeHandoffServer(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    const p = parsed.protocol.toLowerCase();
    if (p === "http:" || p === "https:" || p === "ws:" || p === "wss:") return s;
    return "";
  } catch {
    return "";
  }
}

function parseCollabHandoffUrlInner(rawUrl: string, depth: number): CollabHandoffTarget | null {
  try {
    const u = new URL(rawUrl, "http://localhost");
    const params = u.searchParams;
    if (depth === 0) {
      const nestedOpen = params.get("open")?.trim();
      if (nestedOpen) {
        const lower = nestedOpen.toLowerCase();
        if (
          lower.startsWith("amalgative://") ||
          lower.startsWith("amalgative-redline://") ||
          lower.startsWith("https://")
        ) {
          return parseCollabHandoffUrlInner(nestedOpen, 1);
        }
      }
    }
    const server = sanitizeHandoffServer(params.get("server")?.trim() ?? "");
    const code = params.get("code")?.trim() ?? "";
    const fileId = params.get("fileId")?.trim() || undefined;
    const rawPage = params.get("page")?.trim();
    const parsedPage = rawPage ? Number.parseInt(rawPage, 10) : NaN;
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage - 1 : undefined;
    const isResourcePath = u.pathname.replace(/\/+$/, "").toLowerCase().endsWith("/open/resource");
    const markupId = (params.get("markupId") || (isResourcePath ? null : params.get("id")))?.trim() || undefined;
    const pinId = params.get("pinId")?.trim() || undefined;
    const reqId = params.get("reqId")?.trim() || undefined;
    const signer = params.get("signer")?.trim() || undefined;
    const token = params.get("token")?.trim() || undefined;
    const recordJobId = (params.get("recordJob") || params.get("jobId") || params.get("job"))?.trim() || undefined;
    const recordWorkspace = params.get("workspace")?.trim() || undefined;
    const pki = params.get("pki")?.trim() || undefined;
    const doc = params.get("doc")?.trim() || undefined;
    const rawRole = params.get("role")?.trim().toLowerCase();
    const role = rawRole === "view" || rawRole === "markup" ? rawRole : undefined;

    let kind: CollabHandoffTarget["kind"] | null = null;
    let trailCode: string | undefined;
    let resourceId: string | undefined;
    const rawKindParam = params.get("kind")?.trim().toLowerCase() ?? "";
    const rawIdParam = params.get("id")?.trim() || undefined;
    const rawLabelParam = params.get("label")?.trim() || undefined;

    if (u.protocol === "amalgative:") {
      if (u.hostname.toLowerCase() === "connect") {
        const targetUrl = params.get("url")?.trim() || server;
        if (!targetUrl) return null;
        return {
          kind: "connect",
          server: targetUrl,
          code: "",
          ...(pki ? { pki } : {}),
        };
      }
      if (u.hostname.toLowerCase() === "open") {
        if (rawKindParam === "sign_request") {
          const resolvedReq = reqId || rawIdParam || code;
          if (!resolvedReq) return null;
          return {
            kind: "sign",
            server,
            code,
            reqId: resolvedReq,
            ...(rawIdParam ? { resourceId: rawIdParam } : {}),
            ...(signer ? { signer } : {}),
            ...(token ? { token } : {}),
            ...(recordJobId ? { recordJobId } : {}),
            ...(recordWorkspace ? { recordWorkspace } : {}),
            ...(doc || rawLabelParam ? { doc: doc || rawLabelParam } : {}),
          };
        }
        if (rawKindParam === "planroom" || rawKindParam === "huddle") {
          const resolvedCode = code || rawIdParam || "";
          if (!resolvedCode) return null;
          return {
            kind: rawKindParam,
            server,
            code: resolvedCode,
            ...(rawIdParam ? { resourceId: rawIdParam } : {}),
            ...(fileId ? { fileId } : {}),
            ...(page !== undefined ? { page } : {}),
            ...(pinId ? { pinId } : {}),
            ...(doc || rawLabelParam ? { doc: doc || rawLabelParam } : {}),
          };
        }
        return null;
      }
      return null;
    } else if (u.protocol === "amalgative-redline:") {
      const hostPart = u.hostname ? [u.hostname] : [];
      const pathParts = u.pathname.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
      const combined = [...hostPart, ...pathParts].join("/");
      if (combined.toLowerCase() === "open" && rawKindParam === "sign_request") {
        const resolvedReq = reqId || rawIdParam || code;
        if (!resolvedReq) return null;
        return {
          kind: "sign",
          server,
          code,
          reqId: resolvedReq,
          ...(rawIdParam ? { resourceId: rawIdParam } : {}),
          ...(signer ? { signer } : {}),
          ...(token ? { token } : {}),
          ...(recordJobId ? { recordJobId } : {}),
          ...(recordWorkspace ? { recordWorkspace } : {}),
          ...(doc || rawLabelParam ? { doc: doc || rawLabelParam } : {}),
        };
      }
      if (combined.toLowerCase() === "open" && (rawKindParam === "planroom" || rawKindParam === "huddle")) {
        const resolvedCode = code || rawIdParam || "";
        if (!resolvedCode) return null;
        return {
          kind: rawKindParam,
          server,
          code: resolvedCode,
          ...(rawIdParam ? { resourceId: rawIdParam } : {}),
          ...(fileId ? { fileId } : {}),
          ...(page !== undefined ? { page } : {}),
          ...(pinId ? { pinId } : {}),
          ...(doc || rawLabelParam ? { doc: doc || rawLabelParam } : {}),
        };
      }
      const appPathParsed = parseWebPathParts(`/${combined}`);
      if (appPathParsed) {
        kind = appPathParsed.kind;
        trailCode = appPathParsed.trailCode;
      } else {
        const hostOrPath = (u.hostname || u.pathname.replace(/^\/+/, "")).toLowerCase();
        const seg = u.pathname.replace(/^\/+|\/+$/g, "");
        if (hostOrPath.startsWith("planroom")) kind = "planroom";
        else if (hostOrPath.startsWith("huddle")) kind = "huddle";
        else if (hostOrPath.startsWith("sign")) kind = "sign";
        else if (hostOrPath.startsWith("punch")) kind = "punch";
        else if (hostOrPath.startsWith("connect")) kind = "connect";
        if (seg && seg.toLowerCase() !== kind) trailCode = decodeURIComponent(seg);
      }
    } else if (isResourcePath) {
      if (rawKindParam === "sign_request") {
        const resolvedReq = reqId || rawIdParam || code;
        if (!resolvedReq) return null;
        const isHttpOrigin = (u.protocol === "http:" || u.protocol === "https:") && u.origin !== "null";
        return {
          kind: "sign",
          server: server || (isHttpOrigin ? u.origin : ""),
          code,
          reqId: resolvedReq,
          ...(rawIdParam ? { resourceId: rawIdParam } : {}),
          ...(signer ? { signer } : {}),
          ...(token ? { token } : {}),
          ...(recordJobId ? { recordJobId } : {}),
          ...(recordWorkspace ? { recordWorkspace } : {}),
          ...(doc || rawLabelParam ? { doc: doc || rawLabelParam } : {}),
        };
      }
      if (rawKindParam !== "planroom" && rawKindParam !== "huddle") return null;
      kind = rawKindParam;
      resourceId = rawIdParam;
    } else {
      const pathParsed = parseWebPathParts(u.pathname);
      const qKind = params.get("collab")?.toLowerCase();
      kind =
        pathParsed?.kind ??
        (qKind === "planroom"
          ? "planroom"
          : qKind === "huddle"
            ? "huddle"
            : qKind === "sign"
              ? "sign"
              : qKind === "punch"
                ? "punch"
                : qKind === "connect"
                  ? "connect"
                  : null);
      trailCode = pathParsed?.trailCode;
    }
    if (!kind) return null;
    const isHttpOrigin = (u.protocol === "http:" || u.protocol === "https:") && u.origin !== "null";
    const finalServer =
      kind === "connect"
        ? sanitizeHandoffServer(params.get("url")?.trim() ?? "") || server
        : server || (isResourcePath && isHttpOrigin ? u.origin : "");
    const finalCode = code || (isResourcePath ? resourceId ?? "" : kind !== "sign" && kind !== "connect" ? trailCode ?? "" : "");
    const finalReqId = reqId || (kind === "sign" ? trailCode : undefined);
    const finalDoc = doc || (isResourcePath ? rawLabelParam : undefined);
    if (kind === "connect") {
      if (!finalServer) return null;
    } else if (kind === "sign") {
      if (!finalReqId && !finalCode) return null;
    } else if (kind === "punch") {
      if (!finalCode && !markupId && page === undefined) return null;
    } else if (!finalCode) {
      return null;
    }

    return {
      kind,
      server: finalServer,
      code: finalCode,
      ...(resourceId ? { resourceId } : {}),
      ...(fileId ? { fileId } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(markupId ? { markupId } : {}),
      ...(pinId ? { pinId } : {}),
      ...(finalReqId ? { reqId: finalReqId } : {}),
      ...(signer ? { signer } : {}),
      ...(token ? { token } : {}),
      ...(recordJobId ? { recordJobId } : {}),
      ...(recordWorkspace ? { recordWorkspace } : {}),
      ...(pki ? { pki } : {}),
      ...(role ? { role } : {}),
      ...(finalDoc ? { doc: finalDoc } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Read any Draft/web collaboration handoff parameters from `window.location` once
 * on startup and strip them cleanly via `history.replaceState` so reloads don't re-trigger.
 */
export function consumeCollabHandoffFromWindow(): CollabHandoffTarget | null {
  if (typeof window === "undefined" || !window.location?.href) return null;
  const target = parseCollabHandoffUrl(window.location.href);
  if (!target) return null;
  const source: "web" | "app" =
    window.location.protocol === "amalgative-redline:" || window.location.protocol === "amalgative:" ? "app" : "web";
  if (typeof window.history?.replaceState === "function") {
    const u = new URL(window.location.href);
    u.searchParams.delete("server");
    u.searchParams.delete("url");
    u.searchParams.delete("pki");
    u.searchParams.delete("code");
    u.searchParams.delete("fileId");
    u.searchParams.delete("page");
    u.searchParams.delete("markupId");
    u.searchParams.delete("pinId");
    u.searchParams.delete("reqId");
    u.searchParams.delete("signer");
    u.searchParams.delete("token");
    u.searchParams.delete("recordJob");
    u.searchParams.delete("jobId");
    u.searchParams.delete("job");
    u.searchParams.delete("workspace");
    u.searchParams.delete("role");
    u.searchParams.delete("collab");
    u.searchParams.delete("kind");
    u.searchParams.delete("id");
    u.searchParams.delete("label");
    u.searchParams.delete("doc");
    u.searchParams.delete("open");
    const isHandoffPath =
      parseWebPathParts(u.pathname) !== null ||
      u.pathname.replace(/\/+$/, "").toLowerCase().endsWith("/open/resource");
    const cleanPath = isHandoffPath ? "/" : u.pathname;
    const qs = u.searchParams.toString();
    window.history.replaceState(null, "", `${cleanPath}${qs ? `?${qs}` : ""}${u.hash}`);
  }
  return { ...target, source };
}

let pendingHandoff: CollabHandoffTarget | null = null;

/** Store a pending collaboration handoff so a newly mounted panel can pick it up without races. */
export function setPendingCollabHandoff(target: CollabHandoffTarget | null): void {
  pendingHandoff = target;
}

/** Take and clear any queued collaboration handoff target once consumed by CollabPanel. */
export function takePendingCollabHandoff(): CollabHandoffTarget | null {
  const next = pendingHandoff;
  pendingHandoff = null;
  return next;
}
