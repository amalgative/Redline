import test from "node:test";
import assert from "node:assert/strict";
import { parseCollabHandoffUrl } from "./collabHandoff.ts";

test("parseCollabHandoffUrl parses Plan Room and Huddle web + desktop protocol URLs", () => {
  const prWeb = parseCollabHandoffUrl(
    "https://redline.amalgative.com/planroom?server=https%3A%2F%2Fcollab.example.com&code=PR-42&fileId=file-9",
  );
  assert.deepEqual(prWeb, {
    kind: "planroom",
    server: "https://collab.example.com",
    code: "PR-42",
    fileId: "file-9",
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
});
