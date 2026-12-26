import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ServerInfoSchema,
  buildServerLoginUrl,
  davUrlsForServer,
  describeCloudCapabilities,
  disabledServerServices,
  fetchMySpaces,
  isServerServiceEnabled,
  normalizeMySpaces,
  fetchServerAuthConfig,
  fetchServerAuthSession,
  fetchServerInfo,
  fetchServerOwnSessions,
  logoutOtherServerSessions,
  logoutServerAuth,
  startEmailAuth,
  startOidcAuth,
  verifyEmailAuth,
} from "./serverAuthClient.ts";
import type { HttpTransport } from "./huddleClient.ts";
import {
  checkServerAuthConfig,
  checkServerInfo,
  discoveredPkiRelayUrl,
  listOwnServerSessions,
  resolveWebPkiRelayUrl,
  serverPkiRelayUrl,
  sessionForServer,
  setServerSessionToken,
  signOutOtherServerDevices,
  signOutServerAuth,
  tokenForServer,
  useServerAuthStore,
  verifyEmailSignIn,
} from "../state/serverAuthStore.ts";

function jsonTransport(handler: (method: string, url: string, headers?: Record<string, string>, body?: string | Uint8Array) => { status: number; json: unknown }): HttpTransport {
  return {
    async send(req) {
      const r = handler(req.method, req.url, req.headers, req.body);
      return {
        status: r.status,
        json: r.json,
        bytes: new TextEncoder().encode(JSON.stringify(r.json)),
        header: () => "application/json",
      };
    },
  };
}

test("fetchServerAuthConfig falls back to off when server returns 404 (pre-0.3.0)", async () => {
  const http = jsonTransport(() => ({ status: 404, json: { error: "not found" } }));
  const r = await fetchServerAuthConfig("https://collab.firm.example/", http);
  assert.ok(r.ok);
  assert.equal(r.value.mode, "off");
  assert.equal(r.value.emailEnabled, false);
  assert.equal(r.value.oidcEnabled, false);
});

test("email OTP sign-in, store session lookup, OIDC start, and logout work cleanly", async () => {
  const sessionObj = {
    id: "sess-1",
    identity: "alice@firm.example",
    name: "Alice",
    provider: "email" as const,
    createdAt: 1000,
    expiresAt: Date.now() + 3_600_000,
    lastSeen: 1000,
    revokedAt: null,
  };
  let loggedOut = false;
  const http = jsonTransport((method, url, headers) => {
    if (method === "GET" && url.endsWith("/auth/config")) {
      return {
        status: 200,
        json: {
          mode: "optional",
          emailEnabled: true,
          oidcEnabled: true,
          oidcIssuer: "https://idp.firm.example",
          allowedDomains: ["firm.example"],
          sessionTtlHours: 168,
          legacyJoinAllowed: true,
        },
      };
    }
    if (method === "POST" && url.endsWith("/auth/email/start")) {
      return { status: 200, json: { ok: true, challengeId: "ch-1", expiresInSec: 600 } };
    }
    if (method === "POST" && url.endsWith("/auth/email/verify")) {
      return { status: 200, json: { ok: true, token: "ams_testtoken123", session: sessionObj } };
    }
    if (method === "GET" && url.includes("/auth/oidc/start")) {
      return { status: 200, json: { authorizeUrl: "https://idp.firm.example/auth?state=s1", state: "s1" } };
    }
    if (method === "GET" && url.endsWith("/auth/session")) {
      assert.equal(headers?.authorization, "Bearer ams_manualtoken456");
      return { status: 200, json: { ok: true, session: { ...sessionObj, provider: "oidc" } } };
    }
    if (method === "POST" && url.endsWith("/auth/logout")) {
      loggedOut = true;
      return { status: 200, json: { ok: true, revoked: "sess-1" } };
    }
    return { status: 404, json: { error: "unexpected" } };
  });

  const cfg = await checkServerAuthConfig("collab.firm.example:8788", http);
  assert.ok(cfg.ok && cfg.value.emailEnabled && cfg.value.oidcEnabled);

  const started = await startEmailAuth("http://collab.firm.example:8788", "alice@firm.example", http);
  assert.ok(started.ok && started.value.challengeId === "ch-1");

  const directVerify = await verifyEmailAuth("http://collab.firm.example:8788", {
    challengeId: "ch-1",
    email: "alice@firm.example",
    code: "123456",
  }, http);
  assert.ok(directVerify.ok && directVerify.value.token === "ams_testtoken123");

  const verified = await verifyEmailSignIn("http://collab.firm.example:8788", "ch-1", "alice@firm.example", "123456", http);
  assert.ok(verified.ok);
  assert.equal(tokenForServer("http://collab.firm.example:8788"), "ams_testtoken123");
  assert.equal(sessionForServer("http://collab.firm.example:8788")?.identity, "alice@firm.example");

  const oidc = await startOidcAuth("http://collab.firm.example:8788", "https://redline.amalgative.com", http);
  assert.ok(oidc.ok && oidc.value.state === "s1");

  const fetched = await fetchServerAuthSession("http://collab.firm.example:8788", "ams_manualtoken456", http);
  assert.ok(fetched.ok && fetched.value.provider === "oidc");

  const stored = await setServerSessionToken("http://collab.firm.example:8788", "ams_manualtoken456", http);
  assert.ok(stored.ok && tokenForServer("http://collab.firm.example:8788") === "ams_manualtoken456");

  await signOutServerAuth("http://collab.firm.example:8788", http);
  assert.equal(loggedOut, true);
  assert.equal(tokenForServer("http://collab.firm.example:8788"), null);

  const directLogout = await logoutServerAuth("http://collab.firm.example:8788", "ams_manualtoken456", http);
  assert.ok(directLogout.ok && directLogout.value.revoked === "sess-1");
});

test("fetchServerInfo, checkServerAuthConfig (/info preference + 404 fallback), and PKI relay discovery", async () => {
  useServerAuthStore.setState({ infos: {}, configs: {}, sessions: {}, pendingCallbackToken: null });
  const authPayload = {
    mode: "optional" as const,
    emailEnabled: true,
    oidcEnabled: false,
    oidcIssuer: null,
    allowedDomains: ["firm.example"],
    sessionTtlHours: 168,
    legacyJoinAllowed: true,
  };
  let sawInfo = false;
  let sawAuthConfig = false;
  const infoHttp = jsonTransport((method, url) => {
    if (method === "GET" && url === "https://info.firm.example/info") {
      sawInfo = true;
      return {
        status: 200,
        json: {
          name: "amalgative-server",
          version: "0.2.1",
          license: "Apache-2.0",
          adminConfigured: true,
          pkiRelay: { enabled: true },
          auth: authPayload,
          schemas: { redline: "1.4.0", protocol: "1" },
        },
      };
    }
    if (method === "GET" && url === "https://info.firm.example/auth/config") {
      sawAuthConfig = true;
      return { status: 200, json: authPayload };
    }
    if (method === "GET" && url === "https://disabled.firm.example/info") {
      return {
        status: 200,
        json: {
          name: "amalgative-server",
          version: "0.2.1",
          pkiRelay: { enabled: false },
        },
      };
    }
    return { status: 404, json: { error: "not found" } };
  });

  const infoRes = await fetchServerInfo("https://info.firm.example/", infoHttp);
  assert.ok(infoRes.ok);
  assert.equal(infoRes.value.version, "0.2.1");
  assert.equal(infoRes.value.pkiRelay?.enabled, true);
  assert.equal(infoRes.value.schemas?.redline, "1.4.0");

  // checkServerAuthConfig should prefer /info and hydrate both infos & configs in one call.
  sawInfo = false;
  sawAuthConfig = false;
  const cfgFromInfo = await checkServerAuthConfig("https://info.firm.example", infoHttp);
  assert.ok(cfgFromInfo.ok && cfgFromInfo.value.mode === "optional" && cfgFromInfo.value.emailEnabled);
  assert.equal(sawInfo, true);
  assert.equal(sawAuthConfig, false);
  assert.equal(serverPkiRelayUrl("https://info.firm.example"), "https://info.firm.example/pki");
  assert.equal(discoveredPkiRelayUrl(), "https://info.firm.example/pki");

  // Explicit setting wins over discovered relay; empty setting falls back to discovered server.
  assert.equal(resolveWebPkiRelayUrl("https://custom-relay.example/"), "https://custom-relay.example/");
  assert.equal(resolveWebPkiRelayUrl("   "), "https://info.firm.example/pki");

  // Server with pkiRelay disabled returns null from serverPkiRelayUrl and no cloud badges.
  const disabledRes = await checkServerInfo("https://disabled.firm.example", infoHttp);
  assert.ok(disabledRes.ok);
  assert.equal(serverPkiRelayUrl("https://disabled.firm.example"), null);
  assert.deepEqual(describeCloudCapabilities(infoRes.value), []);

  // Optional Server v0.2.5+ capabilities.cloud extensions parse cleanly and preserve unknown fields.
  const cloudHttp = jsonTransport((method, url) =>
    method === "GET" && url === "https://cloud.firm.example/info"
      ? {
          status: 200,
          json: {
            name: "amalgative-cloud",
            version: "0.2.5",
            pkiRelay: { enabled: true },
            capabilities: {
              cloud: {
                enabled: true,
                tier: "enterprise",
                oidcRoleMapping: true,
                presignedDownloads: true,
                projectHub: true,
                mentionNotifications: true,
              },
            },
          },
        }
      : { status: 404, json: { error: "not found" } },
  );
  const cloudInfo = await fetchServerInfo("https://cloud.firm.example", cloudHttp);
  assert.ok(cloudInfo.ok);
  assert.deepEqual(describeCloudCapabilities(cloudInfo.value), [
    "OIDC Role Mapping",
    "Presigned Blob Offload",
    "Project Hub",
    "@Mention Notifications",
  ]);

  // Older server returning 404 on /info still falls back to /auth/config cleanly.
  const cfgFallback = await checkServerAuthConfig("https://legacy.firm.example", infoHttp);
  assert.ok(cfgFallback.ok && cfgFallback.value.mode === "off");

  useServerAuthStore.setState({ infos: {}, configs: {}, sessions: {}, pendingCallbackToken: null });
});

test("Server v0.2.4 email challenge timing, buildServerLoginUrl, /auth/sessions, and /auth/logout-others", async () => {
  useServerAuthStore.setState({ infos: {}, configs: {}, sessions: {}, pendingCallbackToken: null });
  const futureExp = Date.now() + 300_000;
  let challengeMode: "both" | "expiresAtOnly" | "expiresInSecOnly" = "both";
  let revokedOthers = false;

  const sessionObj = {
    id: "sess-cur",
    identity: "alice@firm.example",
    name: "Alice",
    provider: "email" as const,
    createdAt: 1000,
    expiresAt: Date.now() + 3_600_000,
    lastSeen: 2000,
    revokedAt: null,
  };

  const http = jsonTransport((method, url, headers) => {
    if (method === "POST" && url.endsWith("/auth/email/start")) {
      if (challengeMode === "both") return { status: 200, json: { ok: true, challengeId: "ch-b", expiresInSec: 600, expiresAt: futureExp } };
      if (challengeMode === "expiresAtOnly") return { status: 200, json: { ok: true, challengeId: "ch-a", expiresAt: futureExp } };
      return { status: 200, json: { ok: true, challengeId: "ch-s", expiresInSec: 600 } };
    }
    if (method === "GET" && url.endsWith("/auth/session")) {
      return { status: 200, json: { ok: true, session: sessionObj } };
    }
    if (method === "GET" && url.endsWith("/auth/sessions")) {
      assert.equal(headers?.authorization, "Bearer ams_tok");
      return {
        status: 200,
        json: {
          ok: true,
          sessions: [
            { ...sessionObj, current: true },
            { ...sessionObj, id: "sess-other", provider: "oidc", current: false },
          ].filter((s) => !revokedOthers || s.current),
        },
      };
    }
    if (method === "POST" && url.endsWith("/auth/logout-others")) {
      assert.equal(headers?.authorization, "Bearer ams_tok");
      revokedOthers = true;
      return { status: 200, json: { ok: true, revoked: 1 } };
    }
    return { status: 404, json: { error: "not found" } };
  });

  challengeMode = "both";
  const rBoth = await startEmailAuth("https://collab.firm.example", "alice@firm.example", http);
  assert.ok(rBoth.ok && rBoth.value.expiresInSec === 600 && rBoth.value.expiresAt === futureExp);

  challengeMode = "expiresAtOnly";
  const rAt = await startEmailAuth("https://collab.firm.example", "alice@firm.example", http);
  assert.ok(rAt.ok && rAt.value.expiresAt === futureExp && rAt.value.expiresInSec > 0);

  challengeMode = "expiresInSecOnly";
  const rSec = await startEmailAuth("https://collab.firm.example", "alice@firm.example", http);
  assert.ok(rSec.ok && rSec.value.expiresInSec === 600 && rSec.value.expiresAt > Date.now());

  assert.equal(buildServerLoginUrl("https://collab.firm.example/"), "https://collab.firm.example/login");
  assert.equal(
    buildServerLoginUrl("collab.firm.example:8788", "http://127.0.0.1:1420/"),
    "http://collab.firm.example:8788/login?app_redirect=http%3A%2F%2F127.0.0.1%3A1420%2F",
  );

  // Store helpers return 401 when not signed in.
  const noList = await listOwnServerSessions("https://collab.firm.example", http);
  assert.ok(!noList.ok && noList.status === 401);
  const noLogout = await signOutOtherServerDevices("https://collab.firm.example", http);
  assert.ok(!noLogout.ok && noLogout.status === 401);

  assert.ok((await setServerSessionToken("https://collab.firm.example", "ams_tok", http)).ok);

  const directList = await fetchServerOwnSessions("https://collab.firm.example", "ams_tok", http);
  assert.ok(directList.ok && directList.value.length === 2);

  const storeList = await listOwnServerSessions("https://collab.firm.example", http);
  assert.ok(storeList.ok && storeList.value.some((s) => s.current) && storeList.value.some((s) => !s.current));

  const directOut = await logoutOtherServerSessions("https://collab.firm.example", "ams_tok", http);
  assert.ok(directOut.ok && directOut.value.revoked === 1);

  const storeOut = await signOutOtherServerDevices("https://collab.firm.example", http);
  assert.ok(storeOut.ok && storeOut.value.revoked === 1);

  const afterOut = await listOwnServerSessions("https://collab.firm.example", http);
  assert.ok(afterOut.ok && afterOut.value.length === 1 && afterOut.value[0]!.current);

  useServerAuthStore.setState({ infos: {}, configs: {}, sessions: {}, pendingCallbackToken: null });
});

test("ServerInfoSchema and describeCloudCapabilities accept v0.2.12 & Cloud keys", async () => {
  const { ServerInfoSchema, describeCloudCapabilities } = await import("./serverAuthClient.ts");
  const parsed = ServerInfoSchema.parse({
    version: "0.2.12",
    connectUri: "amalgative://connect?url=https%3A%2F%2Fs.example&pki=%2Fpki",
    mdns: { enabled: true, service: "_amalgative._tcp.local" },
    resumableUploads: { enabled: true, endpoint: "/uploads", maxChunkBytes: 8388608 },
    signRequests: { enabled: true },
    capabilities: {
      cloud: {
        orgId: "org-1",
        projectHub: true,
        mentions: true,
        oidcGroupMapping: true,
        directBlobDownload: true,
        clientApi: true,
        notificationStream: true,
      },
    },
  });
  assert.equal(parsed.signRequests?.enabled, true);
  assert.equal(parsed.resumableUploads?.maxChunkBytes, 8388608);
  const badges = describeCloudCapabilities(parsed);
  assert.ok(badges.includes("OIDC Role Mapping"));
  assert.ok(badges.includes("Presigned Blob Offload"));
  assert.ok(badges.includes("@Mention Notifications"));
  assert.ok(badges.includes("Cloud Client API"));
  assert.ok(badges.includes("Live Notifications"));
});

test("Server v0.2.13 deepLinks advertises Cross-App Deep Links even without cloud capabilities", () => {
  const parsed = ServerInfoSchema.parse({
    version: "0.2.13",
    deepLinks: { enabled: true, openPath: "/open/resource", scheme: "amalgative://open" },
  });
  assert.equal(parsed.deepLinks?.enabled, true);
  assert.equal(parsed.deepLinks?.openPath, "/open/resource");
  assert.equal(parsed.deepLinks?.scheme, "amalgative://open");
  assert.deepEqual(describeCloudCapabilities(parsed), ["Cross-App Deep Links"]);
});

test("ServerInfoSchema parses v0.2.14 mailIntegration + Cloud mail capabilities, davUrlsForServer & fetchMySpaces", async () => {
  const info = ServerInfoSchema.parse({
    mailIntegration: {
      enabled: true,
      caldavPath: "/caldav/team/",
      carddavPath: "/carddav/directory/",
      spacesPath: "/me/spaces",
      mailShares: true,
    },
    capabilities: { cloud: { mailThreads: true, mailSync: true } },
  });
  assert.deepEqual(describeCloudCapabilities(info), ["Mail Integration", "Mail Threads", "E2EE Mail Sync"]);
  assert.deepEqual(davUrlsForServer("https://srv.example/", info), {
    caldavUrl: "https://srv.example/caldav/team/",
    carddavUrl: "https://srv.example/carddav/directory/",
  });
  const okRes = await fetchMySpaces("https://srv.example", "ams_tok", {
    send: async (req) => {
      assert.equal(req.url, "https://srv.example/me/spaces");
      assert.equal(req.headers?.authorization, "Bearer ams_tok");
      return {
        status: 200,
        bytes: new Uint8Array(),
        header: () => null,
        json: {
          identity: "a@b.com",
          planrooms: [{ id: "pr-1", name: "Main Tower", role: "host" }],
          draftSpaces: [{ id: "ds-1", name: "Arch Model", role: "editor" }],
        },
      };
    },
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.value.planrooms.length, 1);
    assert.equal(okRes.value.draftSpaces.length, 1);
  }
  const failRes = await fetchMySpaces("https://srv.example", "ams_bad", {
    send: async () => ({ status: 401, bytes: new Uint8Array(), header: () => null, json: { error: "unauthorized" } }),
  });
  assert.equal(failRes.ok, false);
});

test("normalizeMySpaces prefers Server v0.2.15 flat spaces[] and falls back to planrooms/draftSpaces", () => {
  const flat = normalizeMySpaces({
    identity: "a@b.com",
    planrooms: [{ id: "pr-old", name: "Old PR", role: "viewer" }],
    draftSpaces: [],
    spaces: [
      { id: "pr-1", kind: "planroom", label: "Tower Plans", role: "host" },
      { id: "sq-1", kind: "sequence_room", label: "Master Schedule", role: "editor" },
    ],
  });
  assert.equal(flat.length, 2);
  assert.equal(flat[0]!.id, "pr-1");
  assert.equal(flat[1]!.kind, "sequence_room");

  const fallback = normalizeMySpaces({
    identity: "a@b.com",
    planrooms: [{ id: "pr-1", name: "Tower", role: "host" }],
    draftSpaces: [{ id: "ds-1", name: "Model", role: "editor" }],
  });
  assert.deepEqual(fallback, [
    { id: "pr-1", kind: "planroom", label: "Tower", role: "host" },
    { id: "ds-1", kind: "draft_space", label: "Model", role: "editor" },
  ]);
});

test("Server v0.2.17 /info services snapshot, disabledServerServices, and 503 service disabled error", async () => {
  const parsed = ServerInfoSchema.parse({
    name: "amalgative-server",
    version: "0.2.17",
    services: {
      redline: true,
      draft: true,
      sequence: true,
      mailDav: false,
      mailShares: true,
      mailAutoReply: false,
      mcp: true,
      pkiRelay: false,
      record: false,
    },
  });
  assert.equal(isServerServiceEnabled(parsed, "redline"), true);
  assert.equal(isServerServiceEnabled(parsed, "mailDav"), false);
  assert.equal(isServerServiceEnabled(parsed, "pkiRelay"), false);
  assert.equal(isServerServiceEnabled(parsed, "record"), false);
  assert.deepEqual(disabledServerServices(parsed), ["Mail DAV", "Auto-Reply", "PKI Relay", "Record"]);

  // Legacy servers without `services` default apps to enabled and pkiRelay to pkiRelay.enabled.
  const legacy = ServerInfoSchema.parse({ pkiRelay: { enabled: false } });
  assert.equal(isServerServiceEnabled(legacy, "redline"), true);
  assert.equal(isServerServiceEnabled(legacy, "pkiRelay"), false);
  assert.deepEqual(disabledServerServices(legacy), []);

  const disabledRes = await fetchServerInfo(
    "https://srv.example",
    jsonTransport(() => ({ status: 503, json: { error: "service disabled", service: "redline" } })),
  );
  assert.equal(disabledRes.ok, false);
  if (!disabledRes.ok) {
    assert.equal(disabledRes.reason, "service_disabled");
    assert.match(disabledRes.message, /Service disabled on server \(redline\)/);
  }
});
