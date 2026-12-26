import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCollabHandoffUrls,
  buildServerResourceOpenUrl,
  parseCollabHandoffUrl,
} from "./collabHandoff.ts";

test("parseCollabHandoffUrl parses Plan Room and Huddle web, universal /open, and desktop protocol URLs", () => {
  const prWeb = parseCollabHandoffUrl(
    "https://redline.amalgative.com/planroom?server=https%3A%2F%2Fcollab.example.com&code=PR-42&fileId=file-9",
  );
  assert.deepEqual(prWeb, {
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "file-9",
  });

  const prOpen = parseCollabHandoffUrl(
    "https://redline.amalgative.com/open/planroom/?server=https%3A%2F%2Fcollab.example.com&code=PR-42&fileId=file-9",
  );
  assert.deepEqual(prOpen, prWeb);

  const hubOpen = parseCollabHandoffUrl(
    "https://open.amalgative.com/redline/open/huddle?server=https%3A%2F%2Fh.example.com&code=HUD-88",
  );
  assert.deepEqual(hubOpen, {
    kind: "huddle",
    server: "https://h.example.com",
    code: "HUD-88",
  });

  const prProto = parseCollabHandoffUrl(
    "amalgative-redline://planroom?server=http://localhost:8080&code=ABC-1",
  );
  assert.deepEqual(prProto, {
    kind: "planroom",
    server: "http://localhost:8080",
    code: "ABC-1",
  });

  const huddleWeb = parseCollabHandoffUrl(
    "https://redline.amalgative.com/huddle?server=https://h.example.com&code=HUD-77",
  );
  assert.deepEqual(huddleWeb, {
    kind: "huddle",
    server: "https://h.example.com",
    code: "HUD-77",
  });

  const queryForm = parseCollabHandoffUrl(
    "http://localhost:1458/?collab=planroom&server=http://127.0.0.1:8080&code=RM-2",
  );
  assert.deepEqual(queryForm, {
    kind: "planroom",
    server: "http://127.0.0.1:8080",
    code: "RM-2",
  });

  assert.equal(parseCollabHandoffUrl("https://redline.amalgative.com/?action=new-pdf"), null);
  assert.equal(parseCollabHandoffUrl("https://redline.amalgative.com/planroom?server=http://x"), null);
  assert.equal(parseCollabHandoffUrl("https://redline.amalgative.com/unknown/planroom?code=ABC"), null);
});

test("buildCollabHandoffUrls produces reversible web universal links and desktop deep links", () => {
  const built = buildCollabHandoffUrls({
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "sheet-7",
  });
  assert.equal(
    built.webUrl,
    "https://redline.amalgative.com/open/planroom?server=https%3A%2F%2Fcollab.example.com&code=PR-42&fileId=sheet-7",
  );
  assert.equal(
    built.appUrl,
    "amalgative-redline://planroom?server=https%3A%2F%2Fcollab.example.com&code=PR-42&fileId=sheet-7",
  );
  assert.deepEqual(parseCollabHandoffUrl(built.webUrl), {
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "sheet-7",
  });
  assert.deepEqual(parseCollabHandoffUrl(built.appUrl), {
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "sheet-7",
  });

  const withRole = buildCollabHandoffUrls({
    kind: "huddle",
    server: "https://collab.example.com",
    code: "HUD-9",
    role: "view",
  });
  assert.deepEqual(parseCollabHandoffUrl(withRole.webUrl), {
    kind: "huddle",
    server: "https://collab.example.com",
    code: "HUD-9",
    role: "view",
  });

  const withDoc = buildCollabHandoffUrls({
    kind: "sign",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "f-1",
    reqId: "sr-1",
    doc: "Contract-Rev3.pdf",
  });
  const parsedDoc = parseCollabHandoffUrl(withDoc.webUrl);
  assert.equal(parsedDoc?.doc, "Contract-Rev3.pdf");
  assert.equal(parsedDoc?.reqId, "sr-1");
  assert.equal(parsedDoc?.fileId, "f-1");

  const deep = buildCollabHandoffUrls({
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "sheet-7",
    page: 2,
    markupId: "mk-19",
    pinId: "pin-4",
  });
  assert.deepEqual(parseCollabHandoffUrl(deep.webUrl), {
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "sheet-7",
    page: 2,
    markupId: "mk-19",
    pinId: "pin-4",
  });

  // Desktop custom scheme with /open/:kind/:code and legacy ?id= alias
  assert.deepEqual(
    parseCollabHandoffUrl("amalgative-redline://open/punch/P-12?page=4&id=mk-88"),
    {
      kind: "punch",
      server: "",
      code: "P-12",
      page: 3,
      markupId: "mk-88",
    },
  );

  // Server v0.2.12 connect URI and /open/sign signer token
  assert.deepEqual(
    parseCollabHandoffUrl("amalgative://connect?url=https%3A%2F%2Fcollab.firm.example&pki=%2Fpki"),
    {
      kind: "connect",
      server: "https://collab.firm.example",
      code: "",
      pki: "/pki",
    },
  );
  const signTok = parseCollabHandoffUrl("https://redline.amalgative.com/open/sign?reqId=sr-9&signer=ada%40x.com&code=PR1&fileId=f2&token=srs_abc");
  assert.equal(signTok?.kind, "sign");
  assert.equal(signTok?.reqId, "sr-9");
  assert.equal(signTok?.token, "srs_abc");
});

test("Server v0.2.13 cross-app resource deep links (/open/resource, amalgative://open, amalgative-redline://open)", () => {
  const built = buildServerResourceOpenUrl(
    "https://collab.firm.example/",
    { kind: "planroom", id: "pr-101", code: "ABC-123", label: "IFC Set" },
    { openPath: "/open/resource", scheme: "amalgative://open" },
  );
  assert.equal(
    built.webOpenUrl,
    "https://collab.firm.example/open/resource?kind=planroom&id=pr-101&code=ABC-123&label=IFC+Set",
  );
  assert.equal(
    built.appOpenUrl,
    "amalgative://open?kind=planroom&id=pr-101&code=ABC-123&label=IFC+Set",
  );

  assert.deepEqual(parseCollabHandoffUrl(built.webOpenUrl), {
    kind: "planroom",
    server: "https://collab.firm.example",
    code: "ABC-123",
    resourceId: "pr-101",
    doc: "IFC Set",
  });
  assert.deepEqual(parseCollabHandoffUrl(built.appOpenUrl), {
    kind: "planroom",
    server: "",
    code: "ABC-123",
    resourceId: "pr-101",
    doc: "IFC Set",
  });
  assert.deepEqual(
    parseCollabHandoffUrl("amalgative-redline://open?kind=huddle&id=hu-9&label=Coordination"),
    {
      kind: "huddle",
      server: "",
      code: "hu-9",
      resourceId: "hu-9",
      doc: "Coordination",
    },
  );
  // Draft & Sequence resources are ignored by Redline's handoff parser.
  assert.equal(parseCollabHandoffUrl("https://collab.firm.example/open/resource?kind=draft_space&id=ds-1"), null);
  assert.equal(parseCollabHandoffUrl("amalgative://open?kind=sequence_room&id=sq-1"), null);
});

test("parseCollabHandoffUrl parses sign_request deep links and ignores mail_thread", () => {
  const sigOpen = parseCollabHandoffUrl(
    "amalgative://open?server=https%3A%2F%2Fcollab.firm.example&kind=sign_request&id=sr-99&signer=a%40b.com&token=srs_1",
  );
  assert.equal(sigOpen?.kind, "sign");
  assert.equal(sigOpen?.reqId, "sr-99");
  assert.equal(sigOpen?.signer, "a@b.com");
  assert.equal(sigOpen?.token, "srs_1");
  const sigWeb = parseCollabHandoffUrl("https://collab.firm.example/open/resource?kind=sign_request&id=sr-77&label=Submittal");
  assert.equal(sigWeb?.kind, "sign");
  assert.equal(sigWeb?.reqId, "sr-77");
  assert.equal(sigWeb?.doc, "Submittal");
  assert.equal(parseCollabHandoffUrl("amalgative://open?kind=mail_thread&id=thr-1"), null);
  assert.equal(
    buildServerResourceOpenUrl("https://collab.firm.example", { kind: "mail_thread", id: "thr-1" }).appOpenUrl,
    "amalgative://open?kind=mail_thread&id=thr-1",
  );
  assert.equal(parseCollabHandoffUrl("amalgative://open?kind=record_job&id=rec-1"), null);
  assert.equal(
    buildServerResourceOpenUrl("https://collab.firm.example", { kind: "record_job", id: "rec-1" }).appOpenUrl,
    "amalgative://open?kind=record_job&id=rec-1",
  );
});

test("parseCollabHandoffUrl unwraps a single-level ?open= wrapper URL", () => {
  const wrapped =
    "https://redline.amalgative.com/?open=" +
    encodeURIComponent("amalgative://open?kind=planroom&id=pr-42&code=ROOM-42&label=Permit");
  assert.deepEqual(parseCollabHandoffUrl(wrapped), {
    kind: "planroom",
    server: "",
    code: "ROOM-42",
    resourceId: "pr-42",
    doc: "Permit",
  });

  const wrappedWeb =
    "https://redline.amalgative.com/?open=" +
    encodeURIComponent("https://collab.firm.example/open/resource?kind=huddle&id=hu-7&label=MEP");
  assert.deepEqual(parseCollabHandoffUrl(wrappedWeb), {
    kind: "huddle",
    server: "https://collab.firm.example",
    code: "hu-7",
    resourceId: "hu-7",
    doc: "MEP",
  });

  // Depth guard: double-wrapped ?open= must NOT recurse past 1 hop.
  const doubleWrapped =
    "https://redline.amalgative.com/?open=" +
    encodeURIComponent(wrapped);
  assert.equal(parseCollabHandoffUrl(doubleWrapped), null);

  // Non-allowlisted scheme is rejected.
  assert.equal(
    parseCollabHandoffUrl("https://redline.amalgative.com/?open=" + encodeURIComponent("javascript:alert(1)")),
    null,
  );
});

test("parseCollabHandoffUrl preserves recordJob and workspace on /open/sign handoffs", () => {
  const parsed = parseCollabHandoffUrl(
    "https://collab.firm.example/open/sign?reqId=sr_1&signer=a%40b.com&token=srs_1&recordJob=job-42&workspace=ws-main",
  );
  assert.equal(parsed?.kind, "sign");
  assert.equal(parsed?.reqId, "sr_1");
  assert.equal(parsed?.signer, "a@b.com");
  assert.equal(parsed?.token, "srs_1");
  assert.equal(parsed?.recordJobId, "job-42");
  assert.equal(parsed?.recordWorkspace, "ws-main");

  const rebuilt = buildCollabHandoffUrls({
    kind: "sign",
    server: "https://collab.firm.example",
    code: "",
    reqId: "sr_1",
    recordJobId: "job-42",
    recordWorkspace: "ws-main",
  });
  assert.ok(rebuilt.webUrl.includes("recordJob=job-42"));
  assert.ok(rebuilt.webUrl.includes("workspace=ws-main"));
});
