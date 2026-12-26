/**
 * Private `amalgative/cloud` Client API (`/cloud/me`, `/cloud/projects`,
 * `/cloud/projects/:id/links`, `/cloud/notifications`, and fetch-SSE
 * `/cloud/notifications/stream`).
 *
 * Uses `fetch` streaming rather than native `EventSource` because the Cloud
 * SSE stream requires an `Authorization: Bearer <ams_token>` header.
 */

import { defaultTransport, serverBase, type HttpTransport } from "./huddleClient";

/** Outbound webhook event names emitted by Amalgative Server v0.2.17+. */
export type ServerWebhookEvent =
  | "huddle.finished"
  | "planroom.checkin"
  | "planroom.deleted"
  | "draftspace.created"
  | "draftspace.deleted"
  | "draft.push"
  | "draft.branch"
  | "signrequest.created"
  | "signrequest.updated"
  | "signrequest.completed"
  | "signrequest.deleted"
  | "upload.aborted"
  | "mailshare.revoked"
  | "auth.session.revoked"
  | "link.revoked"
  | "owner_token.created"
  | "owner_token.revoked"
  | "member.updated"
  | "service.toggled"
  | "backup.downloaded"
  | "webhook.test";

export interface CloudOrg {
  orgId: string;
  slug: string;
  displayName: string;
  planTier?: string;
  subscriptionStatus?: string;
  /** Default role assigned to org sessions (`"owner"` enables self-serve org & billing routes). */
  defaultRole?: string;
}

export interface CloudProjectLink {
  projectId: string;
  kind: "planroom" | "draft_space" | "sequence_room" | "huddle" | "mail_thread" | "record_job";
  resourceId: string;
  label: string;
  linkedAt: number;
  /** Additive custom-scheme deep link (`amalgative://open?...`) from Cloud v0.1.0+. */
  openUrl?: string;
  /** Additive HTTPS handoff link (`<publicUrl>/open/resource?...`) from Cloud v0.1.0+. */
  webOpenUrl?: string;
}

export interface CloudProject {
  id: string;
  orgId: string;
  name: string;
  createdAt: number;
  links?: CloudProjectLink[];
}

export interface CloudMeResponse {
  org: CloudOrg;
  actor: { kind: "user"; identity: string; role?: string } | { kind: "admin" };
  projects: CloudProject[];
}

/** Whether the current Cloud org/actor holds owner privileges for self-serve org, project, and billing routes. */
export function isCloudOrgOwner(
  org: CloudOrg | null | undefined,
  actor?: CloudMeResponse["actor"] | null,
): boolean {
  if (actor?.kind === "admin") return true;
  if (actor?.kind === "user" && actor.role === "owner") return true;
  return org?.defaultRole === "owner";
}

export interface CloudMentionNotification {
  id: string;
  projectId?: string;
  recipient: string;
  actor: string;
  resourceKind: "huddle" | "planroom" | "draft_space" | "sequence_room" | "mail_thread" | "record_job" | "sign_request" | string;
  resourceId: string;
  excerpt: string;
  at: number;
  readAt?: number | null;
}

export interface SseEvent {
  event: string;
  data: string;
}

function cloudHeaders(token: string, orgId?: string): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${token}` };
  if (orgId) h["x-amalgative-org"] = orgId;
  return h;
}

export async function fetchCloudMe(
  server: string,
  token: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudMeResponse | null> {
  const base = serverBase(server);
  if (!base || !token) return null;
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/me`,
      headers: cloudHeaders(token, orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      return reply.json as CloudMeResponse;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchCloudProjects(
  server: string,
  token: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudProject[]> {
  const base = serverBase(server);
  if (!base || !token) return [];
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/projects`,
      headers: cloudHeaders(token, orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const p = (reply.json as { projects?: CloudProject[] }).projects;
      return Array.isArray(p) ? p : [];
    }
    return [];
  } catch {
    return [];
  }
}

export async function fetchCloudProjectLinks(
  server: string,
  token: string,
  projectId: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudProjectLink[]> {
  const base = serverBase(server);
  if (!base || !token || !projectId) return [];
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/links`,
      headers: cloudHeaders(token, orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const l = (reply.json as { links?: CloudProjectLink[] }).links;
      return Array.isArray(l) ? l : [];
    }
    return [];
  } catch {
    return [];
  }
}

export async function fetchCloudNotifications(
  server: string,
  token: string,
  opts?: { unreadOnly?: boolean; orgId?: string },
  transport: HttpTransport = defaultTransport,
): Promise<CloudMentionNotification[]> {
  const base = serverBase(server);
  if (!base || !token) return [];
  try {
    const qs = opts?.unreadOnly === false ? "" : "?unread=1";
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/notifications${qs}`,
      headers: cloudHeaders(token, opts?.orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const list = (reply.json as { notifications?: CloudMentionNotification[] }).notifications;
      return Array.isArray(list) ? list : [];
    }
    return [];
  } catch {
    return [];
  }
}

export async function markCloudNotificationRead(
  server: string,
  token: string,
  notificationId: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<boolean> {
  const base = serverBase(server);
  if (!base || !token || !notificationId) return false;
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/notifications/${encodeURIComponent(notificationId)}/read`,
      headers: cloudHeaders(token, orgId),
    });
    return reply.status >= 200 && reply.status < 300;
  } catch {
    return false;
  }
}

/** Parse complete Server-Sent Events blocks out of a streaming text buffer. */
export function parseSseEvents(buffer: string): { events: SseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: SseEvent[] = [];
  for (const block of blocks) {
    if (!block.trim() || block.trim().startsWith(":")) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) events.push({ event, data: dataLines.join("\n") });
  }
  return { events, rest };
}

/**
 * Subscribe to Cloud `GET /cloud/notifications/stream` using fetch streaming
 * with `Authorization: Bearer` header and bounded exponential backoff reconnect.
 */
export async function subscribeCloudNotificationStream(opts: {
  server: string;
  token: string;
  orgId?: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  onConnected?: (info: { recipient?: string; orgId?: string }) => void;
  onMention?: (note: CloudMentionNotification) => void;
  onError?: (err: unknown) => void;
}): Promise<void> {
  const base = serverBase(opts.server);
  if (!base || !opts.token) return;
  const doFetch = opts.fetchImpl ?? fetch;
  let backoffMs = 1000;

  while (!opts.signal.aborted) {
    try {
      const res = await doFetch(`${base}/cloud/notifications/stream`, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          ...cloudHeaders(opts.token, opts.orgId),
        },
        signal: opts.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status === 401 || res.status === 403 || res.status === 404) return;
        throw new Error(`SSE HTTP ${res.status}`);
      }
      backoffMs = 1000;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (!opts.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parsed = parseSseEvents(buf);
        buf = parsed.rest;
        for (const ev of parsed.events) {
          if (ev.event === "connected") {
            try {
              opts.onConnected?.(JSON.parse(ev.data) as { recipient?: string; orgId?: string });
            } catch {
              opts.onConnected?.({});
            }
          } else if (ev.event === "mention") {
            try {
              const note = JSON.parse(ev.data) as CloudMentionNotification;
              if (note && typeof note.id === "string") opts.onMention?.(note);
            } catch {
              /* ignore malformed event */
            }
          }
        }
      }
    } catch (e) {
      if (opts.signal.aborted) return;
      opts.onError?.(e);
    }
    if (opts.signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, backoffMs);
      opts.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
    backoffMs = Math.min(30_000, backoffMs * 2);
  }
}

export interface CloudAuditEvent {
  ts: number;
  actor: string;
  action: string;
  detail: string;
}

/**
 * Fetch organization audit events from `GET /cloud/audit` (`Track F4`).
 * Degrades cleanly to `{ supported: false, events: [] }` on 404/405.
 */
export async function fetchCloudAuditEvents(
  server: string,
  token: string,
  opts: { orgId?: string; limit?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ supported: boolean; events: CloudAuditEvent[] }> {
  const base = serverBase(server);
  if (!base || !token) return { supported: false, events: [] };
  const doFetch = opts.fetchImpl ?? fetch;
  const qs = opts.limit ? `?limit=${encodeURIComponent(String(opts.limit))}` : "";
  try {
    const res = await doFetch(`${base}/cloud/audit${qs}`, {
      method: "GET",
      headers: cloudHeaders(token, opts.orgId),
    });
    if (res.status === 404 || res.status === 405) return { supported: false, events: [] };
    if (!res.ok) return { supported: true, events: [] };
    const body = (await res.json()) as { events?: unknown[] };
    const raw = Array.isArray(body?.events) ? body.events : [];
    const events: CloudAuditEvent[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      events.push({
        ts: typeof e.ts === "number" ? e.ts : typeof e.at === "number" ? e.at : Date.now(),
        actor: typeof e.actor === "string" ? e.actor : typeof e.who === "string" ? e.who : "system",
        action: typeof e.action === "string" ? e.action : typeof e.what === "string" ? e.what : "event",
        detail: typeof e.detail === "string" ? e.detail : "",
      });
    }
    return { supported: true, events };
  } catch {
    return { supported: false, events: [] };
  }
}

function cloudJsonHeaders(token: string, orgId?: string): Record<string, string> {
  return {
    ...cloudHeaders(token, orgId),
    "content-type": "application/json",
  };
}

/** Update org metadata (`PATCH /cloud/org`) for Cloud v0.1.0+ org owners. */
export async function updateCloudOrg(
  server: string,
  token: string,
  patch: { displayName?: string },
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudOrg | null> {
  const base = serverBase(server);
  if (!base || !token) return null;
  try {
    const reply = await transport.send({
      method: "PATCH",
      url: `${base}/cloud/org`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify(patch),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const obj = reply.json as { org?: CloudOrg };
      return obj.org && typeof obj.org.orgId === "string" ? obj.org : (reply.json as CloudOrg);
    }
    return null;
  } catch {
    return null;
  }
}

/** Create a new Cloud project (`POST /cloud/projects`). */
export async function createCloudProject(
  server: string,
  token: string,
  name: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudProject | null> {
  const base = serverBase(server);
  const cleanName = name.trim();
  if (!base || !token || !cleanName) return null;
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/projects`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify({ name: cleanName }),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const obj = reply.json as { project?: CloudProject };
      return obj.project && typeof obj.project.id === "string" ? obj.project : (reply.json as CloudProject);
    }
    return null;
  } catch {
    return null;
  }
}

/** Delete a Cloud project (`DELETE /cloud/projects/:id`). */
export async function deleteCloudProject(
  server: string,
  token: string,
  projectId: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<boolean> {
  const base = serverBase(server);
  if (!base || !token || !projectId) return false;
  try {
    const reply = await transport.send({
      method: "DELETE",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}`,
      headers: cloudHeaders(token, orgId),
    });
    return reply.status >= 200 && reply.status < 300;
  } catch {
    return false;
  }
}

/** Link a resource (Plan Room, Huddle, Draft Space, Sequence Room) to a Cloud project (`POST /cloud/projects/:id/links`). */
export async function addCloudProjectLink(
  server: string,
  token: string,
  projectId: string,
  link: { kind: CloudProjectLink["kind"]; resourceId: string; label: string },
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudProjectLink | null> {
  const base = serverBase(server);
  if (!base || !token || !projectId || !link.resourceId.trim()) return null;
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/links`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify(link),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const obj = reply.json as { link?: CloudProjectLink };
      return obj.link && typeof obj.link.resourceId === "string" ? obj.link : (reply.json as CloudProjectLink);
    }
    return null;
  } catch {
    return null;
  }
}

/** Remove a resource link from a Cloud project (`DELETE /cloud/projects/:id/links`). */
export async function removeCloudProjectLink(
  server: string,
  token: string,
  projectId: string,
  kind: CloudProjectLink["kind"],
  resourceId: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<boolean> {
  const base = serverBase(server);
  if (!base || !token || !projectId || !resourceId) return false;
  try {
    const reply = await transport.send({
      method: "DELETE",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/links`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify({ kind, resourceId }),
    });
    return reply.status >= 200 && reply.status < 300;
  } catch {
    return false;
  }
}

/** Open a self-serve Stripe/Cloud billing session (`POST /cloud/billing/checkout` or `/cloud/billing/portal`). */
export async function openCloudBillingSession(
  server: string,
  token: string,
  mode: "checkout" | "portal",
  opts?: { planTier?: string; returnUrl?: string },
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const base = serverBase(server);
  if (!base || !token) return { ok: false, error: "Sign in to a Cloud-enabled server first." };
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/billing/${mode}`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify({
        ...(opts?.planTier ? { planTier: opts.planTier } : {}),
        ...(opts?.returnUrl ? { returnUrl: opts.returnUrl } : {}),
      }),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const url = (reply.json as { url?: unknown }).url;
      if (typeof url === "string" && url.trim()) return { ok: true, url: url.trim() };
      return { ok: false, error: "Billing response did not include a redirect URL." };
    }
    const err =
      reply.json && typeof reply.json === "object"
        ? String((reply.json as { error?: unknown; message?: unknown }).error ?? (reply.json as { message?: unknown }).message ?? "")
        : "";
    return { ok: false, error: err || `Billing request failed (HTTP ${reply.status}).` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface CloudProjectMember {
  identity: string;
  handle?: string;
  role: "owner" | "member" | "viewer" | string;
  addedAt?: number;
}

export interface CloudOrgUsage {
  projects: number;
  seats: number;
  storageBytes: number;
}

export interface CloudOrgDetails {
  org: CloudOrg;
  usage?: CloudOrgUsage;
  members?: CloudProjectMember[];
}

export interface CloudProjectActivityItem {
  id: string;
  ts: number;
  actor: string;
  action: string;
  detail: string;
  resourceKind?: string;
  resourceId?: string;
}

/** Fetch detailed org metadata, usage, and member list (`GET /cloud/org`). Degrades cleanly to `null` on 403/404. */
export async function fetchCloudOrgDetails(
  server: string,
  token: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudOrgDetails | null> {
  const base = serverBase(server);
  if (!base || !token) return null;
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/org`,
      headers: cloudHeaders(token, orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const obj = reply.json as { org?: CloudOrg; usage?: CloudOrgUsage; members?: CloudProjectMember[] };
      if (obj.org && typeof obj.org.orgId === "string") {
        return {
          org: obj.org,
          ...(obj.usage && typeof obj.usage === "object" ? { usage: obj.usage } : {}),
          ...(Array.isArray(obj.members) ? { members: obj.members } : {}),
        };
      }
      const flat = reply.json as CloudOrg;
      return typeof flat.orgId === "string" ? { org: flat } : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fetch recent activity for a Cloud project (`GET /cloud/projects/:id/activity?limit=50`).
 * Parses both Amalgative Cloud (`eventType`/`summary`/`at`) and legacy (`action`/`detail`/`ts`) shapes.
 */
export async function fetchCloudProjectActivity(
  server: string,
  token: string,
  projectId: string,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<CloudProjectActivityItem[]> {
  const base = serverBase(server);
  if (!base || !token || !projectId) return [];
  try {
    const reply = await transport.send({
      method: "GET",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/activity?limit=50`,
      headers: cloudHeaders(token, orgId),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      const raw =
        (reply.json as { activity?: unknown[]; events?: unknown[] }).activity ??
        (reply.json as { events?: unknown[] }).events;
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((e, i) => ({
          id: typeof e.id === "string" ? e.id : `act-${i}`,
          ts: typeof e.at === "number" ? e.at : typeof e.ts === "number" ? e.ts : Date.now(),
          actor: typeof e.actor === "string" ? e.actor : typeof e.who === "string" ? e.who : "system",
          action:
            typeof e.eventType === "string"
              ? e.eventType
              : typeof e.action === "string"
                ? e.action
                : typeof e.what === "string"
                  ? e.what
                  : "update",
          detail:
            typeof e.summary === "string"
              ? e.summary
              : typeof e.detail === "string"
                ? e.detail
                : "",
          ...(typeof e.resourceKind === "string" ? { resourceKind: e.resourceKind } : {}),
          ...(typeof e.resourceId === "string" ? { resourceId: e.resourceId } : {}),
        }));
    }
    return [];
  } catch {
    return [];
  }
}

/** Invite or add a member to a Cloud project (`POST /cloud/projects/:id/members`). */
export async function inviteCloudProjectMember(
  server: string,
  token: string,
  projectId: string,
  member: { identity: string; handle?: string; role: "owner" | "member" | "viewer" },
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<{ ok: true; member: CloudProjectMember } | { ok: false; error: string }> {
  const base = serverBase(server);
  const identity = member.identity.trim();
  if (!base || !token || !projectId || !identity) {
    return { ok: false, error: "Server, project, and member email/identity are required." };
  }
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/members`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify({
        identity,
        ...(member.handle?.trim() ? { handle: member.handle.trim() } : {}),
        role: member.role,
      }),
    });
    if (reply.status >= 200 && reply.status < 300) {
      const obj = reply.json && typeof reply.json === "object" ? (reply.json as { member?: CloudProjectMember }) : null;
      return {
        ok: true,
        member: obj?.member ?? { identity, ...(member.handle?.trim() ? { handle: member.handle.trim() } : {}), role: member.role },
      };
    }
    const err =
      reply.json && typeof reply.json === "object"
        ? String((reply.json as { error?: unknown; message?: unknown }).error ?? (reply.json as { message?: unknown }).message ?? "")
        : "";
    return { ok: false, error: err || `Invite failed (HTTP ${reply.status}).` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface CloudMailThreadInput {
  resourceId: string;
  subject?: string;
  from?: string;
  date?: string;
  snippet?: string;
  mode?: "link" | "snapshot";
  emlBase64?: string;
  attachments?: Array<{ name: string; contentType?: string; sizeBytes?: number; sha256?: string }>;
}

export interface CloudMailThreadReply {
  link: CloudProjectLink;
  mode: "link" | "snapshot";
  blobKey?: string | null;
}

/** File an email thread (link or `.eml` snapshot) into a Cloud Project Hub (`POST /cloud/projects/:id/mail-threads`, Cloud v0.2.0+). */
export async function fileCloudMailThread(
  server: string,
  token: string,
  projectId: string,
  input: CloudMailThreadInput,
  orgId?: string,
  transport: HttpTransport = defaultTransport,
): Promise<{ ok: true; value: CloudMailThreadReply } | { ok: false; error: string }> {
  const base = serverBase(server);
  if (!base || !token || !projectId || !input.resourceId.trim()) {
    return { ok: false, error: "Server, project, token, and thread resourceId are required." };
  }
  try {
    const reply = await transport.send({
      method: "POST",
      url: `${base}/cloud/projects/${encodeURIComponent(projectId)}/mail-threads`,
      headers: cloudJsonHeaders(token, orgId),
      body: JSON.stringify({
        resourceId: input.resourceId.trim(),
        ...(input.subject ? { subject: input.subject } : {}),
        ...(input.from ? { from: input.from } : {}),
        ...(input.date ? { date: input.date } : {}),
        ...(input.snippet ? { snippet: input.snippet } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.emlBase64 ? { emlBase64: input.emlBase64 } : {}),
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      }),
    });
    if (reply.status >= 200 && reply.status < 300 && reply.json && typeof reply.json === "object") {
      return { ok: true, value: reply.json as CloudMailThreadReply };
    }
    const err =
      reply.json && typeof reply.json === "object"
        ? String((reply.json as { error?: unknown; message?: unknown }).error ?? (reply.json as { message?: unknown }).message ?? "")
        : "";
    return { ok: false, error: err || `Filing mail thread failed (HTTP ${reply.status}).` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
