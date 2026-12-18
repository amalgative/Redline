import test from "node:test";
import assert from "node:assert/strict";
import { buildCollabHandoffUrls, parseCollabHandoffUrl } from "./collabHandoff.ts";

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
});
