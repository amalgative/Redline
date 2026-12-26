/**
 * HTTP client for Amalgative Server v0.3.0 `/auth/*` endpoints:
 * Email 6-digit OTP / Magic-Link and OIDC / SSO sign-in (Amalgative Server identity API).
 */

import { z } from "zod";
import { defaultTransport, serverBase, type HttpTransport, type Result } from "./huddleClient";

export const ServerAuthModeSchema = z.enum(["off", "optional", "required"]);
export type ServerAuthMode = z.infer<typeof ServerAuthModeSchema>;

export const ServerAuthConfigSchema = z
  .object({
    mode: ServerAuthModeSchema,
    emailEnabled: z.boolean(),
    oidcEnabled: z.boolean(),
    oidcIssuer: z.string().nullable(),
    allowedDomains: z.array(z.string()),
    sessionTtlHours: z.number().int().positive(),
    legacyJoinAllowed: z.boolean(),
  })
  .passthrough();
export type ServerAuthConfig = z.infer<typeof ServerAuthConfigSchema>;

export const ServerServicesSchema = z
  .object({
    redline: z.boolean().optional(),
    draft: z.boolean().optional(),
    sequence: z.boolean().optional(),
    mailDav: z.boolean().optional(),
    mailShares: z.boolean().optional(),
    mailAutoReply: z.boolean().optional(),
    mcp: z.boolean().optional(),
    pkiRelay: z.boolean().optional(),
    record: z.boolean().optional(),
  })
  .passthrough();
export type ServerServices = z.infer<typeof ServerServicesSchema>;
export type ServerServiceKey =
  | "redline"
  | "draft"
  | "sequence"
  | "mailDav"
  | "mailShares"
  | "mailAutoReply"
  | "mcp"
  | "pkiRelay"
  | "record";

const SERVICE_SHORT_LABELS: Record<ServerServiceKey, string> = {
  redline: "Redline",
  draft: "Draft",
  sequence: "Sequence",
  mailDav: "Mail DAV",
  mailShares: "Mail Shares",
  mailAutoReply: "Auto-Reply",
  mcp: "MCP",
  pkiRelay: "PKI Relay",
  record: "Record",
};

export const ServerInfoSchema = z
  .object({
    name: z.string().optional(),
    version: z.string().optional(),
    license: z.string().optional(),
    adminConfigured: z.boolean().optional(),
    connectUri: z.string().optional(),
    services: ServerServicesSchema.optional(),
    pkiRelay: z.object({ enabled: z.boolean() }).passthrough().optional(),
    mdns: z.object({ enabled: z.boolean(), service: z.string().optional() }).passthrough().optional(),
    resumableUploads: z
      .object({
        enabled: z.boolean(),
        endpoint: z.string().optional(),
        maxChunkBytes: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
    signRequests: z.object({ enabled: z.boolean() }).passthrough().optional(),
    deepLinks: z
      .object({
        enabled: z.boolean(),
        openPath: z.string().optional(),
        scheme: z.string().optional(),
      })
      .passthrough()
      .optional(),
    mailIntegration: z
      .object({
        enabled: z.boolean(),
        caldavPath: z.string().optional(),
        carddavPath: z.string().optional(),
        spacesPath: z.string().optional(),
        mailShares: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    auth: ServerAuthConfigSchema.optional(),
    schemas: z.record(z.string(), z.string()).optional(),
    capabilities: z
      .object({
        cloud: z
          .object({
            enabled: z.boolean().optional(),
            tier: z.string().optional(),
            orgId: z.string().optional(),
            oidcRoleMapping: z.boolean().optional(),
            oidcGroupMapping: z.boolean().optional(),
            presignedDownloads: z.boolean().optional(),
            directBlobDownload: z.boolean().optional(),
            projectHub: z.boolean().optional(),
            mentions: z.boolean().optional(),
            mentionNotifications: z.boolean().optional(),
            scim: z.boolean().optional(),
            billing: z.boolean().optional(),
            billingCheckout: z.boolean().optional(),
            clientApi: z.boolean().optional(),
            notificationStream: z.boolean().optional(),
            multiOrg: z.boolean().optional(),
            offsiteBackups: z.boolean().optional(),
            mailThreads: z.boolean().optional(),
            mailSync: z.boolean().optional(),
            selfServeSignup: z.boolean().optional(),
            deepLinks: z.boolean().optional(),
            metrics: z.boolean().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
export type ServerInfo = z.infer<typeof ServerInfoSchema>;

/** Summarize optional Amalgative Cloud capability extensions advertised on `GET /info`. */
export function describeCloudCapabilities(info: ServerInfo | null | undefined): string[] {
  const out: string[] = [];
  if (info?.deepLinks?.enabled === true) out.push("Cross-App Deep Links");
  if (info?.mailIntegration?.enabled === true) out.push("Mail Integration");
  const cloud = info?.capabilities?.cloud;
  if (!cloud) return out;
  if (cloud.oidcGroupMapping || cloud.oidcRoleMapping) out.push("OIDC Role Mapping");
  if (cloud.directBlobDownload || cloud.presignedDownloads) out.push("Presigned Blob Offload");
  if (cloud.projectHub) out.push("Project Hub");
  if (cloud.mentions || cloud.mentionNotifications) out.push("@Mention Notifications");
  if (cloud.mailThreads) out.push("Mail Threads");
  if (cloud.mailSync) out.push("E2EE Mail Sync");
  if (cloud.clientApi) out.push("Cloud Client API");
  if (cloud.notificationStream) out.push("Live Notifications");
  if (cloud.scim) out.push("SCIM");
  if (cloud.multiOrg) out.push("Multi-Org");
  if (cloud.offsiteBackups) out.push("Offsite Backups");
  if (out.length === 0 && cloud.enabled) {
    out.push(cloud.tier ? `Cloud (${cloud.tier})` : "Cloud Enabled");
  }
  return out;
}

/** Check whether a Server v0.2.17+ live-toggled service is enabled on this server. */
export function isServerServiceEnabled(
  info: ServerInfo | null | undefined,
  key: ServerServiceKey,
): boolean {
  const flag = info?.services?.[key];
  if (typeof flag === "boolean") return flag;
  if (key === "pkiRelay") return info?.pkiRelay?.enabled === true;
  return true;
}

/** Return short labels for services explicitly disabled on Server v0.2.17+ `/info`. */
export function disabledServerServices(info: ServerInfo | null | undefined): string[] {
  const svcs = info?.services;
  if (!svcs) return [];
  const out: string[] = [];
  for (const key of Object.keys(SERVICE_SHORT_LABELS) as ServerServiceKey[]) {
    if (svcs[key] === false) out.push(SERVICE_SHORT_LABELS[key]);
  }
  return out;
}

export const ServerAuthSessionSchema = z
  .object({
    id: z.string().min(1),
    identity: z.string().min(1),
    name: z.string(),
    provider: z.enum(["email", "oidc"]),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    lastSeen: z.number().int().nonnegative(),
    revokedAt: z.number().int().nonnegative().nullable(),
  })
  .passthrough();
export type ServerAuthSession = z.infer<typeof ServerAuthSessionSchema>;

export const ServerOwnSessionSchema = ServerAuthSessionSchema.extend({
  current: z.boolean(),
}).passthrough();
export type ServerOwnSession = z.infer<typeof ServerOwnSessionSchema>;

const EmailStartResponseSchema = z
  .object({
    ok: z.literal(true),
    challengeId: z.string().min(1),
    expiresInSec: z.number().positive().optional(),
    expiresAt: z.number().int().positive().optional(),
  })
  .passthrough()
  .refine((v) => v.expiresInSec !== undefined || v.expiresAt !== undefined, {
    message: "Email challenge response must include expiresInSec or expiresAt.",
  });

const OwnSessionsResponseSchema = z
  .object({
    ok: z.literal(true),
    sessions: z.array(ServerOwnSessionSchema),
  })
  .passthrough();

const LogoutOthersResponseSchema = z
  .object({
    ok: z.literal(true),
    revoked: z.number().int().nonnegative(),
  })
  .passthrough();

const SessionMintResponseSchema = z
  .object({
    ok: z.literal(true),
    token: z.string().startsWith("ams_"),
    session: ServerAuthSessionSchema,
  })
  .passthrough();

const SessionCheckResponseSchema = z
  .object({
    ok: z.literal(true),
    session: ServerAuthSessionSchema,
  })
  .passthrough();

const OidcStartResponseSchema = z
  .object({
    authorizeUrl: z.string().url(),
    state: z.string().min(1),
  })
  .passthrough();

function errorFrom(json: unknown, status: number, fallback: string): { reason: string; message: string } {
  if (json && typeof json === "object") {
    const obj = json as { error?: unknown; reason?: unknown; message?: unknown; service?: unknown };
    if (status === 503 && obj.error === "service disabled") {
      const svc = typeof obj.service === "string" && obj.service.trim() ? obj.service.trim() : "";
      return {
        reason: "service_disabled",
        message: svc ? `Service disabled on server (${svc}).` : "Service disabled on server.",
      };
    }
    const msg =
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message
        : typeof obj.error === "string" && obj.error.trim()
          ? obj.error
          : fallback;
    const reason = typeof obj.reason === "string" && obj.reason.trim() ? obj.reason : `http-${status}`;
    return { reason, message: msg };
  }
  return { reason: `http-${status}`, message: fallback };
}

export async function fetchServerInfo(
  base: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<ServerInfo>> {
  const url = `${serverBase(base)}/info`;
  const r = await http.send({ method: "GET", url });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Server info check failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = ServerInfoSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected /info payload." };
  }
  return { ok: true, value: parsed.data };
}

export async function fetchServerAuthConfig(
  base: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<ServerAuthConfig>> {
  const url = `${serverBase(base)}/auth/config`;
  const r = await http.send({ method: "GET", url });
  if (r.status === 404) {
    return {
      ok: true,
      value: {
        mode: "off",
        emailEnabled: false,
        oidcEnabled: false,
        oidcIssuer: null,
        allowedDomains: [],
        sessionTtlHours: 168,
        legacyJoinAllowed: true,
      },
    };
  }
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Auth config check failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = ServerAuthConfigSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected auth configuration." };
  }
  return { ok: true, value: parsed.data };
}

export function buildServerLoginUrl(base: string, appRedirect?: string): string {
  const loginBase = `${serverBase(base)}/login`;
  const trimmed = appRedirect?.trim();
  if (!trimmed) return loginBase;
  const params = new URLSearchParams({ app_redirect: trimmed });
  return `${loginBase}?${params.toString()}`;
}

export async function startEmailAuth(
  base: string,
  email: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<{ challengeId: string; expiresInSec: number; expiresAt: number }>> {
  const url = `${serverBase(base)}/auth/email/start`;
  const r = await http.send({
    method: "POST",
    url,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: email.trim() }),
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Could not send sign-in code (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = EmailStartResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected sign-in challenge." };
  }
  const expiresInSec =
    parsed.data.expiresInSec ?? Math.max(1, Math.round((parsed.data.expiresAt! - Date.now()) / 1000));
  const expiresAt = parsed.data.expiresAt ?? Date.now() + Math.round(expiresInSec * 1000);
  return { ok: true, value: { challengeId: parsed.data.challengeId, expiresInSec, expiresAt } };
}

export async function verifyEmailAuth(
  base: string,
  req: { challengeId: string; email: string; code: string },
  http: HttpTransport = defaultTransport,
): Promise<Result<{ token: string; session: ServerAuthSession }>> {
  const url = `${serverBase(base)}/auth/email/verify`;
  const r = await http.send({
    method: "POST",
    url,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challengeId: req.challengeId,
      email: req.email.trim(),
      code: req.code.trim(),
    }),
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Verification failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = SessionMintResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected auth session." };
  }
  return { ok: true, value: { token: parsed.data.token, session: parsed.data.session } };
}

export async function startOidcAuth(
  base: string,
  redirect?: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<{ authorizeUrl: string; state: string }>> {
  const params = new URLSearchParams({ format: "json" });
  if (redirect && redirect.trim()) params.set("redirect", redirect.trim());
  const url = `${serverBase(base)}/auth/oidc/start?${params.toString()}`;
  const r = await http.send({ method: "GET", url });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `OIDC sign-in is unavailable (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = OidcStartResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected OIDC response." };
  }
  return { ok: true, value: { authorizeUrl: parsed.data.authorizeUrl, state: parsed.data.state } };
}

export async function fetchServerAuthSession(
  base: string,
  token: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<ServerAuthSession>> {
  const url = `${serverBase(base)}/auth/session`;
  const r = await http.send({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${token.trim()}` },
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Session check failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = SessionCheckResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected session payload." };
  }
  return { ok: true, value: parsed.data.session };
}

export async function logoutServerAuth(
  base: string,
  token: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<{ revoked: string }>> {
  const url = `${serverBase(base)}/auth/logout`;
  const r = await http.send({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${token.trim()}` },
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Sign-out failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const revoked =
    r.json && typeof r.json === "object" && "revoked" in r.json && typeof (r.json as { revoked: unknown }).revoked === "string"
      ? (r.json as { revoked: string }).revoked
      : "";
  return { ok: true, value: { revoked } };
}

export async function fetchServerOwnSessions(
  base: string,
  token: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<ServerOwnSession[]>> {
  const url = `${serverBase(base)}/auth/sessions`;
  const r = await http.send({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${token.trim()}` },
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Could not list sessions (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = OwnSessionsResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected sessions payload." };
  }
  return { ok: true, value: parsed.data.sessions };
}

export async function logoutOtherServerSessions(
  base: string,
  token: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<{ revoked: number }>> {
  const url = `${serverBase(base)}/auth/logout-others`;
  const r = await http.send({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${token.trim()}` },
  });
  if (r.status !== 200) {
    const e = errorFrom(r.json, r.status, `Sign-out other devices failed (${r.status}).`);
    return { ok: false, status: r.status, ...e };
  }
  const parsed = LogoutOthersResponseSchema.safeParse(r.json);
  if (!parsed.success) {
    return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected sign-out payload." };
  }
  return { ok: true, value: { revoked: parsed.data.revoked } };
}

export const ServerSpaceEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    role: z.string(),
  })
  .passthrough();
export type ServerSpaceEntry = z.infer<typeof ServerSpaceEntrySchema>;

export const ServerFlatSpaceSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    label: z.string(),
    role: z.string().optional(),
  })
  .passthrough();
export type ServerFlatSpace = z.infer<typeof ServerFlatSpaceSchema>;

export const MySpacesResponseSchema = z
  .object({
    identity: z.string(),
    planrooms: z.array(ServerSpaceEntrySchema).default([]),
    draftSpaces: z.array(ServerSpaceEntrySchema).default([]),
    spaces: z.array(ServerFlatSpaceSchema).optional(),
  })
  .passthrough();
export type MySpacesResponse = z.infer<typeof MySpacesResponseSchema>;

/** Normalize Server v0.2.15+ flat `spaces[]` with fallback to v0.2.14 `planrooms` / `draftSpaces`. */
export function normalizeMySpaces(res: MySpacesResponse): ServerFlatSpace[] {
  if (Array.isArray(res.spaces) && res.spaces.length > 0) {
    return res.spaces;
  }
  return [
    ...res.planrooms.map((p) => ({ id: p.id, kind: "planroom", label: p.name, role: p.role })),
    ...res.draftSpaces.map((d) => ({ id: d.id, kind: "draft_space", label: d.name, role: d.role })),
  ];
}

/** Fetch spaces accessible to the current vouched `ams_...` session (`GET /me/spaces`, Server v0.2.14+). */
export async function fetchMySpaces(
  base: string,
  token: string,
  http: HttpTransport = defaultTransport,
): Promise<Result<MySpacesResponse>> {
  const root = serverBase(base);
  if (!root || !token.trim()) {
    return { ok: false, status: 0, reason: "invalid", message: "Server URL and session token are required." };
  }
  try {
    const r = await http.send({
      method: "GET",
      url: `${root}/me/spaces`,
      headers: { authorization: `Bearer ${token.trim()}` },
    });
    if (r.status !== 200) {
      const e = errorFrom(r.json, r.status, `Could not load My Spaces (${r.status}).`);
      return { ok: false, status: r.status, ...e };
    }
    const parsed = MySpacesResponseSchema.safeParse(r.json);
    if (!parsed.success) {
      return { ok: false, status: 500, reason: "bad-reply", message: "The server returned an unexpected spaces payload." };
    }
    return { ok: true, value: parsed.data };
  } catch (e) {
    return { ok: false, status: 0, reason: "network", message: e instanceof Error ? e.message : String(e) };
  }
}

/** Build CalDAV & CardDAV directory URLs advertised by Server v0.2.14+ (`mailIntegration`). */
export function davUrlsForServer(
  base: string,
  info?: ServerInfo | null,
): { caldavUrl: string; carddavUrl: string } {
  const root = serverBase(base);
  const calPath = (info?.mailIntegration?.caldavPath || "/caldav/team/").replace(/^\/?/, "/");
  const cardPath = (info?.mailIntegration?.carddavPath || "/carddav/directory/").replace(/^\/?/, "/");
  return {
    caldavUrl: root ? `${root}${calPath}` : "",
    carddavUrl: root ? `${root}${cardPath}` : "",
  };
}
