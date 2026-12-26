import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createServerSignRequest,
  deleteServerSignRequest,
  fetchServerSignRequest,
  postServerSignRequestEvent,
} from "./signRequestsClient.ts";
import type { HttpReply, HttpTransport } from "./huddleClient.ts";

function jsonReply(status: number, body: unknown): HttpReply {
  return {
    status,
    json: body,
    bytes: new TextEncoder().encode(JSON.stringify(body)),
    header: (n) => (n.toLowerCase() === "content-type" ? "application/json" : null),
  };
}

test("signRequestsClient handles create/fetch/delete and 409 conflicts cleanly", async () => {
  const seen: { method: string; url: string; headers?: Record<string, string> }[] = [];
  const transport: HttpTransport = {
    async send(req) {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      if (req.method === "POST" && req.url.endsWith("/sign-requests")) {
        return jsonReply(201, {
          envelope: { id: "sr-1", title: "Permit Set", status: "pending", signers: [] },
          manageKey: "srm_secret",
          shareUrl: "https://s.example/open/sign?reqId=sr-1",
          signerTokens: { "1": "srs_tok" },
          signerUrls: { "1": "https://s.example/open/sign?reqId=sr-1&token=srs_tok" },
        });
      }
      if (req.method === "GET") {
        return jsonReply(200, { envelope: { id: "sr-1", title: "Permit Set" }, nextEligibleSignerIds: ["1"] });
      }
      if (req.method === "POST" && req.url.endsWith("/events")) {
        return jsonReply(409, { error: "not_current_signer", nextEligibleSignerIds: ["1"] });
      }
      if (req.method === "DELETE") {
        return jsonReply(200, { ok: true });
      }
      return jsonReply(404, {});
    },
  };

  const created = await createServerSignRequest(
    {
      server: "https://s.example",
      title: "Permit Set",
      documentName: "a.pdf",
      documentSha256: "a".repeat(64),
      createdBy: "Host",
      routingOrder: "sequential",
      signers: [{ name: "Ada", email: "ada@example.com" }],
      sendInvites: true,
    },
    transport,
  );
  assert.equal(created.ok, true);
  if (created.ok) assert.equal(created.value.manageKey, "srm_secret");

  const fetched = await fetchServerSignRequest("https://s.example", "sr-1", transport);
  assert.equal(fetched.ok, true);

  const conflict = await postServerSignRequestEvent(
    { server: "https://s.example", reqId: "sr-1", signerId: "2", action: "signed", token: "srs_tok" },
    transport,
  );
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.equal(conflict.code, "not_current_signer");
    assert.deepEqual(conflict.nextEligibleSignerIds, ["1"]);
  }

  const deleted = await deleteServerSignRequest({ server: "https://s.example", reqId: "sr-1", manageKey: "srm_secret" }, transport);
  assert.equal(deleted.ok, true);
  assert.equal(seen[3]?.headers?.["x-manage-key"], "srm_secret");
});

test("createServerSignRequest allows omitted documentSha256 (Server v0.2.14+)", async () => {
  let payload: Record<string, unknown> = {};
  const res = await createServerSignRequest(
    {
      server: "https://s.example",
      title: "Addendum Sign",
      documentName: "addendum.pdf",
      createdBy: "lead@example.com",
      routingOrder: "sequential",
      signers: [{ name: "Alice", email: "alice@example.com" }],
    },
    {
      send: async (req) => {
        payload = JSON.parse(String(req.body ?? "{}")) as Record<string, unknown>;
        return {
          status: 201,
          bytes: new Uint8Array(),
          header: () => null,
          json: {
            envelope: { id: "sr-2", title: "Addendum Sign", signers: [] },
            manageKey: "srm_2",
            shareUrl: "https://s.example/open/sign?reqId=sr-2",
            signerTokens: {},
            signerUrls: {},
          },
        };
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal("documentSha256" in payload, false);
});

test("createServerSignRequest classifies Server v0.2.17 503 service disabled", async () => {
  const res = await createServerSignRequest(
    {
      server: "https://s.example",
      title: "Disabled Test",
      documentName: "doc.pdf",
      createdBy: "lead@example.com",
      routingOrder: "sequential",
      signers: [{ name: "Alice", email: "alice@example.com" }],
    },
    {
      send: async () => ({
        status: 503,
        bytes: new Uint8Array(),
        header: () => null,
        json: { error: "service disabled", service: "redline" },
      }),
    },
  );
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, "service_disabled");
    assert.match(res.message, /Service disabled on server \(redline\)/);
  }
});

test("postServerSignRequestEvent forwards signedSha256 and returns dischargeable completed envelope", async () => {
  const signedSha = "c".repeat(64);
  let sentBody: Record<string, unknown> = {};
  const res = await postServerSignRequestEvent(
    {
      server: "https://s.example",
      reqId: "sr-rec-1",
      signerId: "sig-1",
      action: "signed",
      signedSha256: signedSha,
      token: "srs_tok",
    },
    {
      send: async (req) => {
        sentBody = JSON.parse(String(req.body ?? "{}")) as Record<string, unknown>;
        return jsonReply(200, {
          envelope: {
            schemaVersion: 1,
            id: "sr-rec-1",
            title: "CO Approval",
            documentName: "co.pdf",
            documentSha256: "a".repeat(64),
            signedSha256: signedSha,
            createdAt: 1,
            createdBy: "Record",
            routingOrder: "sequential",
            signers: [{ id: "sig-1", order: 1, name: "Owner", email: "owner@example.com", role: "Owner", status: "signed" }],
            fieldAssignments: [],
            events: [],
            status: "completed",
          },
          nextEligibleSignerIds: [],
        });
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(sentBody.signedSha256, signedSha);
  if (res.ok) {
    assert.equal(res.value.envelope.status, "completed");
    assert.equal(res.value.envelope.signedSha256, signedSha);
  }
});
