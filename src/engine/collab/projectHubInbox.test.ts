import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProjectHubInbox } from "./projectHubInbox.ts";
import type { PunchItem } from "../flags/punchList.ts";
import type { SignatureRequestEnvelope } from "../sign/signatureRequest.ts";
import type { MentionInboxItem } from "./mentionInbox.ts";

test("buildProjectHubInbox merges mentions, open punch items, and pending signature requests with filtering", () => {
  const mentions: MentionInboxItem[] = [
    { id: "m-1", sourceKind: "huddle", roomName: "HVAC Coord", sender: "Jordan", text: "@Reviewer check diffuser", ts: 300 },
  ];
  const punchItems: PunchItem[] = [
    {
      id: "p-1",
      number: "P-01",
      title: "Patch slab penetration",
      page: 1,
      x: 100,
      y: 200,
      trade: "Concrete",
      assignee: "Alex",
      priority: "high",
      punchStatus: "open",
      dueDate: "2026-12-25",
      comments: "",
      photos: [],
      createdAt: 200,
    },
    {
      id: "p-closed",
      number: "P-02",
      title: "Closed item",
      page: 0,
      x: 0,
      y: 0,
      trade: "General",
      assignee: "",
      priority: "low",
      punchStatus: "closed",
      dueDate: "",
      comments: "",
      photos: [],
      createdAt: 400,
    },
  ];
  const signatureEnvelopes: SignatureRequestEnvelope[] = [
    {
      schemaVersion: 1,
      id: "env-1",
      title: "Addendum 02 Approval",
      documentName: "A-101.pdf",
      documentSha256: "abc",
      createdAt: 500,
      createdBy: "Pat",
      routingOrder: "sequential",
      signers: [{ id: "s1", order: 1, name: "Dana", email: "dana@example.com", role: "EOR", status: "pending" }],
      fieldAssignments: [],
      events: [],
      status: "sent",
    },
  ];

  const all = buildProjectHubInbox({ mentions, punchItems, punchDocId: "doc-1", signatureEnvelopes });
  assert.equal(all.length, 3);
  assert.equal(all[0]!.kind, "signature");
  assert.equal(all[1]!.kind, "mention");
  assert.equal(all[2]!.kind, "punch");

  assert.equal(buildProjectHubInbox({ mentions, punchItems, signatureEnvelopes, filter: "punch" }).length, 1);
  assert.equal(buildProjectHubInbox({ mentions, punchItems, signatureEnvelopes, filter: "mention" }).length, 1);
  assert.equal(buildProjectHubInbox({ mentions, punchItems, signatureEnvelopes, filter: "signature" }).length, 1);
});
