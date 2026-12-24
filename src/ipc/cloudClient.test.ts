import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addCloudProjectLink,
  createCloudProject,
  deleteCloudProject,
  fetchCloudOrgDetails,
  fetchCloudProjectActivity,
  fileCloudMailThread,
  inviteCloudProjectMember,
  isCloudOrgOwner,
  openCloudBillingSession,
  parseSseEvents,
  removeCloudProjectLink,
  subscribeCloudNotificationStream,
  updateCloudOrg,
  type ServerWebhookEvent,
} from "./cloudClient.ts";
import type { HttpTransport } from "./huddleClient.ts";

test("parseSseEvents parses multi-event frames and leaves trailing incomplete block", () => {
  const raw =
    `: keepalive\n\n` +
    `event: connected\ndata: {"recipient":"a@b.com"}\n\n` +
    `event: mention\ndata: {"id":"n1","actor":"Bob","excerpt":"@ada check A-101"}\n\n` +
    `event: mention\ndata: {"partial"`;
  const { events, rest } = parseSseEvents(raw);
  assert.equal(events.length, 2);
  assert.equal(events[0]!.event, "connected");
  assert.equal(events[1]!.event, "mention");
  assert.match(rest, /partial/);
});

test("subscribeCloudNotificationStream sends Authorization header and dispatches mention events", async () => {
  const ctrl = new AbortController();
  let gotAuth = "";
  let gotMentionId = "";
  const streamBody = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      controller.enqueue(enc.encode('event: connected\ndata: {"orgId":"org-1"}\n\n'));
      controller.enqueue(
        enc.encode(
          'event: mention\ndata: {"id":"n-42","recipient":"ada@x.com","actor":"Bob","resourceKind":"planroom","resourceId":"pr1","excerpt":"@ada review","at":123}\n\n',
        ),
      );
      controller.close();
    },
  });

  await subscribeCloudNotificationStream({
    server: "https://cloud.example",
    token: "ams_test",
    signal: ctrl.signal,
    fetchImpl: async (_url, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      gotAuth = h.authorization ?? "";
      return new Response(streamBody, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
    onMention: (n) => {
      gotMentionId = n.id;
      ctrl.abort();
    },
  });
  assert.equal(gotAuth, "Bearer ams_test");
  assert.equal(gotMentionId, "n-42");
});

test("Cloud v0.1.0 org-owner API, link CRUD, billing sessions, and ServerWebhookEvent union", async () => {
  const calls: { method: string; url: string; body?: string }[] = [];
  const transport: HttpTransport = {
    async send(req) {
      calls.push({ method: req.method, url: req.url, body: typeof req.body === "string" ? req.body : undefined });
      if (req.method === "PATCH" && req.url.endsWith("/cloud/org")) {
        return {
          status: 200,
          json: { org: { orgId: "org-1", slug: "acme", displayName: "Acme Corp", defaultRole: "owner" } },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "POST" && req.url.endsWith("/cloud/projects")) {
        return {
          status: 201,
          json: { project: { id: "proj-2", orgId: "org-1", name: "Tower B", createdAt: 100 } },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "DELETE" && req.url.endsWith("/cloud/projects/proj-2")) {
        return { status: 204, json: null, bytes: new Uint8Array(), header: () => null };
      }
      if (req.method === "POST" && req.url.endsWith("/cloud/projects/proj-2/links")) {
        return {
          status: 201,
          json: {
            link: {
              projectId: "proj-2",
              kind: "planroom",
              resourceId: "pr-1",
              label: "IFC",
              linkedAt: 200,
              openUrl: "amalgative://open?kind=planroom&id=pr-1",
              webOpenUrl: "https://cloud.example/open/resource?kind=planroom&id=pr-1",
            },
          },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "DELETE" && req.url.endsWith("/cloud/projects/proj-2/links")) {
        return { status: 204, json: null, bytes: new Uint8Array(), header: () => null };
      }
      if (req.method === "POST" && req.url.endsWith("/cloud/billing/portal")) {
        return {
          status: 200,
          json: { url: "https://billing.example/portal/abc" },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "POST" && req.url.endsWith("/cloud/billing/checkout")) {
        return {
          status: 403,
          json: { error: "Owner role required" },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "GET" && req.url.endsWith("/cloud/org")) {
        return {
          status: 200,
          json: {
            org: { orgId: "org-1", slug: "acme", displayName: "Acme Studios", defaultRole: "owner" },
            usage: { projects: 3, seats: 8, storageBytes: 5 * 1024 * 1024 },
            members: [{ identity: "pat@acme.com", role: "owner" }],
          },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "GET" && req.url.includes("/cloud/projects/proj-1/activity")) {
        return {
          status: 200,
          json: {
            activity: [
              { id: "a1", at: 1234, actor: "pat@acme.com", eventType: "file.uploaded", summary: "A-101.pdf", resourceKind: "planroom", resourceId: "pr-1" },
            ],
          },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      return { status: 404, json: null, bytes: new Uint8Array(), header: () => null };
    },
  };

  assert.equal(isCloudOrgOwner({ orgId: "o", slug: "s", displayName: "D", defaultRole: "owner" }), true);
  assert.equal(isCloudOrgOwner({ orgId: "o", slug: "s", displayName: "D", defaultRole: "member" }, { kind: "user", identity: "a@x.com" }), false);
  assert.equal(isCloudOrgOwner({ orgId: "o", slug: "s", displayName: "D" }, { kind: "user", identity: "a@x.com", role: "owner" }), true);
  assert.equal(isCloudOrgOwner({ orgId: "o", slug: "s", displayName: "D" }, { kind: "admin" }), true);

  const updated = await updateCloudOrg("https://cloud.example", "ams_t", { displayName: "Acme Corp" }, "org-1", transport);
  assert.equal(updated?.displayName, "Acme Corp");

  const proj = await createCloudProject("https://cloud.example", "ams_t", "Tower B", "org-1", transport);
  assert.equal(proj?.id, "proj-2");

  const link = await addCloudProjectLink("https://cloud.example", "ams_t", "proj-2", { kind: "planroom", resourceId: "pr-1", label: "IFC" }, "org-1", transport);
  assert.equal(link?.openUrl, "amalgative://open?kind=planroom&id=pr-1");
  assert.equal(link?.webOpenUrl, "https://cloud.example/open/resource?kind=planroom&id=pr-1");

  assert.equal(await removeCloudProjectLink("https://cloud.example", "ams_t", "proj-2", "planroom", "pr-1", "org-1", transport), true);
  assert.equal(await deleteCloudProject("https://cloud.example", "ams_t", "proj-2", "org-1", transport), true);

  const portal = await openCloudBillingSession("https://cloud.example", "ams_t", "portal", undefined, "org-1", transport);
  assert.deepEqual(portal, { ok: true, url: "https://billing.example/portal/abc" });

  const checkout = await openCloudBillingSession("https://cloud.example", "ams_t", "checkout", { planTier: "pro" }, "org-1", transport);
  assert.deepEqual(checkout, { ok: false, error: "Owner role required" });

  const events: ServerWebhookEvent[] = [
    "draft.push",
    "draft.branch",
    "signrequest.created",
    "signrequest.updated",
    "signrequest.completed",
    "signrequest.deleted",
    "upload.aborted",
    "mailshare.revoked",
    "service.toggled",
  ];
  assert.equal(events.length, 9);
  assert.equal(calls.length, 7);
});

test("Cloud member invites, org details, and project activity helpers", async () => {
  const transport: HttpTransport = {
    async send(req) {
      if (req.method === "POST" && req.url.endsWith("/cloud/projects/proj-1/members")) {
        return {
          status: 201,
          json: { member: { identity: "pat@acme.com", handle: "@pat", role: "member", addedAt: 999 } },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "GET" && req.url.endsWith("/cloud/org")) {
        return {
          status: 200,
          json: {
            org: { orgId: "org-1", slug: "acme", displayName: "Acme Studios", defaultRole: "owner" },
            usage: { projects: 3, seats: 8, storageBytes: 5 * 1024 * 1024 },
            members: [{ identity: "pat@acme.com", role: "owner" }],
          },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      if (req.method === "GET" && req.url.includes("/cloud/projects/proj-1/activity")) {
        return {
          status: 200,
          json: {
            activity: [
              { id: "a1", at: 1234, actor: "pat@acme.com", eventType: "file.uploaded", summary: "A-101.pdf", resourceKind: "planroom", resourceId: "pr-1" },
            ],
          },
          bytes: new Uint8Array(),
          header: () => "application/json",
        };
      }
      return { status: 404, json: null, bytes: new Uint8Array(), header: () => null };
    },
  };

  const invited = await inviteCloudProjectMember(
    "https://cloud.example",
    "ams_t",
    "proj-1",
    { identity: "pat@acme.com", handle: "@pat", role: "member" },
    "org-1",
    transport,
  );
  assert.deepEqual(invited, {
    ok: true,
    member: { identity: "pat@acme.com", handle: "@pat", role: "member", addedAt: 999 },
  });

  const orgDetails = await fetchCloudOrgDetails("https://cloud.example", "ams_t", "org-1", transport);
  assert.equal(orgDetails?.org.displayName, "Acme Studios");
  assert.equal(orgDetails?.usage?.projects, 3);
  assert.equal(orgDetails?.members?.length, 1);

  const act = await fetchCloudProjectActivity("https://cloud.example", "ams_t", "proj-1", "org-1", transport);
  assert.equal(act.length, 1);
  assert.equal(act[0]!.action, "file.uploaded");
  assert.equal(act[0]!.detail, "A-101.pdf");
});

test("fileCloudMailThread posts mail_thread link/snapshot to /cloud/projects/:id/mail-threads", async () => {
  let body: Record<string, unknown> | null = null;
  const res = await fileCloudMailThread(
    "https://cloud.example",
    "ams_t",
    "proj-1",
    { resourceId: "thr-42", subject: "RFI-12 Response", mode: "link", snippet: "See sheet A-101" },
    "org-1",
    {
      send: async (req) => {
        assert.equal(req.method, "POST");
        assert.equal(req.url, "https://cloud.example/cloud/projects/proj-1/mail-threads");
        body = JSON.parse(String(req.body ?? "{}")) as Record<string, unknown>;
        return {
          status: 201,
          bytes: new Uint8Array(),
          header: () => null,
          json: {
            mode: "link",
            blobKey: null,
            link: {
              projectId: "proj-1",
              kind: "mail_thread",
              resourceId: "thr-42",
              label: "RFI-12 Response",
              linkedAt: 1,
            },
          },
        };
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(body?.["resourceId"], "thr-42");
  if (res.ok) assert.equal(res.value.link.kind, "mail_thread");
});
