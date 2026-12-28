import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devDir, siblingRepo } from "../testing/devDir.ts";
import type { Markup } from "../scene/markup.ts";
import {
  RECORD_BLOBREF_SCHEMA,
  RECORD_PROMOTION_SCHEMA,
  buildPlanroomRecordBlobRef,
  buildRecordJobDeepLink,
  promoteDiffRegionsToRecordBundle,
  promoteMarkupsToRecordBundle,
  pushRecordPromotionToServer,
  syncPlanroomBlobToRecord,
} from "./recordBridge.ts";

const SHA = "a".repeat(64);

test("buildRecordJobDeepLink emits amalgative-record://open, universal, and webOpenUrl links", () => {
  const links = buildRecordJobDeepLink("job-42", {
    server: "https://collab.firm.example/",
    workspace: "ws-main",
    label: "Civic Center",
  });
  assert.equal(
    links.appUrl,
    "amalgative-record://open?kind=record_job&id=job-42&server=https%3A%2F%2Fcollab.firm.example&workspace=ws-main&label=Civic+Center",
  );
  assert.equal(
    links.universalUrl,
    "amalgative://open?kind=record_job&id=job-42&server=https%3A%2F%2Fcollab.firm.example&workspace=ws-main",
  );
  assert.equal(
    links.webOpenUrl,
    "https://collab.firm.example/open/resource?kind=record_job&id=job-42&label=Civic+Center",
  );
});

test("buildPlanroomRecordBlobRef and promoteMarkupsToRecordBundle preserve Redline authorship and Record shapes", () => {
  const blobRef = buildPlanroomRecordBlobRef({
    server: "https://collab.firm.example/",
    planroomId: "pr-101",
    planroomCode: "PR-101",
    fileId: "file-7",
    version: 3,
    fileName: "A-101.pdf",
    pdfSha256: SHA.toUpperCase(),
    bytes: 4096,
    recordWorkspace: "ws-main",
  });
  assert.equal(blobRef.schema, RECORD_BLOBREF_SCHEMA);
  assert.equal(blobRef.sha256, SHA);
  assert.equal(blobRef.presignCapable, true);
  assert.equal(blobRef.recordBlobUrl, `https://collab.firm.example/record/workspaces/ws-main/blobs/${SHA}`);

  const markups: Markup[] = [
    {
      id: "mk-1",
      type: "rectangle",
      page: 1,
      x: 100,
      y: 200,
      width: 80,
      height: 40,
      author: "L. Rose",
      subject: "Framing",
      comments: "Verify header span",
      style: { strokeColor: "#e11d48", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0.2, lineStyle: "solid" },
      createdAt: 1,
      modifiedAt: 1,
      layerId: null,
    } as unknown as Markup,
  ];

  const rfiBundle = promoteMarkupsToRecordBundle(markups, {
    documentName: "A-101.pdf",
    jobId: "job-42",
    issueType: "rfi",
    pageLabels: ["A-100", "A-101"],
    blobRef,
    exportedAt: "2026-12-26T00:00:00Z",
  });
  assert.equal(rfiBundle.schema, RECORD_PROMOTION_SCHEMA);
  assert.equal(rfiBundle.command, "record.create+anchor.place");
  assert.equal(rfiBundle.count, 1);
  assert.equal(rfiBundle.blobRef?.sha256, SHA);
  const item = rfiBundle.items[0]!;
  assert.equal(item.source, "markup");
  assert.equal(item.recordCreated.record, "rec-rl-mk-1");
  assert.equal(item.recordCreated.type, "rfi");
  assert.equal(item.recordCreated.job, "job-42");
  assert.equal(item.recordCreated.values.question, "Verify header span");
  assert.equal(item.recordCreated.values.redlineMarkupId, "mk-1");
  assert.equal(item.recordCreated.values.redlinePdfSha256, SHA);
  assert.equal(item.anchorPlaced.anchor, "anc-rl-mk-1");
  assert.equal(item.anchorPlaced.sheet, "A-101");
  assert.equal(item.anchorPlaced.revision, "v3");
  assert.equal(item.anchorPlaced.x, 140);
  assert.equal(item.anchorPlaced.y, 220);
  assert.deepEqual(item.anchorPlaced.region, [100, 200, 180, 240]);
  assert.equal(item.anchorPlaced.subjectId, item.recordCreated.record);
});

test("promoteDiffRegionsToRecordBundle converts multi-page diff regions deterministically", () => {
  const pkg = promoteDiffRegionsToRecordBundle(
    [
      { page: 0, sheetLabel: "A-101", kind: "added", rect: [10, 20, 50, 80], pixelCount: 120 },
      { page: 2, kind: "changed", rect: [300, 400, 100, 200] },
    ],
    { documentName: "Rev2.pdf", jobId: "job-7", revision: "Rev 2" },
  );
  assert.equal(pkg.count, 2);
  assert.equal(pkg.items[0]!.recordCreated.record, "rec-diff-p1-1");
  assert.equal(pkg.items[0]!.anchorPlaced.sheet, "A-101");
  assert.equal(pkg.items[0]!.recordCreated.values.redlineDiffKind, "added");
  assert.equal(pkg.items[1]!.recordCreated.record, "rec-diff-p3-2");
  assert.equal(pkg.items[1]!.anchorPlaced.sheet, "p-3");
  assert.deepEqual(pkg.items[1]!.anchorPlaced.region, [100, 200, 300, 400]);
  assert.equal(pkg.items[1]!.anchorPlaced.x, 200);
  assert.equal(pkg.items[1]!.anchorPlaced.y, 300);
});

test("syncPlanroomBlobToRecord handles deduped 201, 413 quota, and 503 disabled responses", async () => {
  const calls: { url: string; method?: string; headers: Record<string, string> }[] = [];
  const makeFetch = (status: number, body: unknown): typeof fetch =>
    (async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

  const ok = await syncPlanroomBlobToRecord(
    {
      server: "https://collab.firm.example/",
      workspace: "ws-main",
      sha256: SHA,
      bytes: new Uint8Array([1, 2, 3]),
      fileName: "A-101.pdf",
      bearerToken: "tok_1",
      hostCode: "hc_1",
    },
    makeFetch(201, { id: SHA, alreadyStored: true, etag: SHA }),
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.alreadyStored, true);
    assert.equal(ok.etag, SHA);
  }
  assert.equal(calls[0]!.method, "PUT");
  assert.equal(calls[0]!.url, `https://collab.firm.example/record/workspaces/ws-main/blobs/${SHA}`);
  assert.equal(calls[0]!.headers["x-record-hint"], "A-101.pdf");
  assert.equal(calls[0]!.headers.authorization, "Bearer tok_1");
  assert.equal(calls[0]!.headers["x-host-code"], "hc_1");

  const quota = await syncPlanroomBlobToRecord(
    { server: "https://collab.firm.example", workspace: "ws-main", sha256: SHA, bytes: new Uint8Array([1]) },
    makeFetch(413, { error: "storage quota exceeded" }),
  );
  assert.equal(quota.ok, false);
  if (!quota.ok) assert.equal(quota.status, 413);

  const disabled = await syncPlanroomBlobToRecord(
    { server: "https://collab.firm.example", workspace: "ws-main", sha256: SHA, bytes: new Uint8Array([1]) },
    makeFetch(503, { error: "service disabled" }),
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) {
    assert.equal(disabled.status, 503);
    assert.match(disabled.error, /disabled/i);
  }
});

test("pushRecordPromotionToServer emits valid Record v0.2.19 event-log union envelopes", async () => {
  const pkg = promoteDiffRegionsToRecordBundle(
    [{ page: 0, sheetLabel: "A-101", kind: "added", rect: [10, 20, 30, 40] }],
    { documentName: "Rev2.pdf", jobId: "job-42", revision: "Rev 2" },
  );
  let sentUrl = "";
  let sentBody: { workspace?: string; sinceCursor?: unknown; events?: Array<Record<string, unknown>> } = {};
  const ok = await pushRecordPromotionToServer(
    {
      server: "https://collab.firm.example/",
      workspace: "ws-main",
      pkg,
      actor: "L. Rose",
      deviceId: "redline-test",
      bearerToken: "tok_abc",
    },
    (async (input, init) => {
      sentUrl = String(input);
      sentBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ accepted: 2, cursor: "c2", events: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.accepted, 2);
    assert.equal(ok.pushedEvents, 2);
  }
  assert.equal(sentUrl, "https://collab.firm.example/record/workspaces/ws-main/events/sync");
  assert.equal(sentBody.workspace, "ws-main");
  assert.equal(sentBody.events?.length, 2);
  const ev0 = sentBody.events![0]!;
  const ev1 = sentBody.events![1]!;
  assert.equal(ev0.id, `${ev0.device}:${ev0.clock}`);
  assert.equal(ev0.type, "record.created");
  assert.equal(ev0.subject, "job/job-42");
  assert.equal(ev1.type, "anchor.placed");
  assert.deepEqual(ev1.deps, [ev0.id]);

  const forbidden = await pushRecordPromotionToServer(
    { server: "https://collab.firm.example", workspace: "ws-main", pkg, actor: "L. Rose" },
    (async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })) as typeof fetch,
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) assert.equal(forbidden.status, 403);

  const disabled = await pushRecordPromotionToServer(
    { server: "https://collab.firm.example", workspace: "ws-main", pkg, actor: "L. Rose" },
    (async () => new Response(JSON.stringify({ error: "service disabled" }), { status: 503 })) as typeof fetch,
  );
  assert.equal(disabled.ok, false);
  if (!disabled.ok) assert.equal(disabled.status, 503);
});

test("buildRecordJobDeepLink URLs parse cleanly through Amalgative Record parseInboundDeepLink when sibling is present", async (t) => {
  const here = dirname(fileURLToPath(import.meta.url));
  const recordRepo = siblingRepo(devDir(join(here, "../../../..")), ["Amalgative Record", "amalgative_record"]);
  if (!recordRepo) {
    t.skip("Amalgative Record sibling checkout absent");
    return;
  }
  const serverClientPath = join(recordRepo, "src", "ipc", "server-client.ts");
  if (!existsSync(serverClientPath)) {
    t.skip("Record src/ipc/server-client.ts absent");
    return;
  }
  const src = readFileSync(serverClientPath, "utf8");
  assert.match(src, /export function parseInboundDeepLink\s*\(/, "Record must export parseInboundDeepLink");
  const mod = (await import(`file://${serverClientPath}`)) as {
    parseInboundDeepLink: (search: string) => { kind: string; id: string; label?: string } | null;
  };
  const links = buildRecordJobDeepLink("job-42", {
    server: "https://srv.example",
    label: "Oak St",
  });
  for (const [name, url, expectLabel] of [
    ["appUrl", links.appUrl, true],
    ["universalUrl", links.universalUrl, false],
    ["webOpenUrl", links.webOpenUrl, true],
  ] as const) {
    const q = url.slice(url.indexOf("?"));
    const parsed = mod.parseInboundDeepLink(q);
    assert.ok(parsed, `${name} should parse through Record parseInboundDeepLink: ${url}`);
    assert.equal(parsed.kind, "record_job", `${name} kind`);
    assert.equal(parsed.id, "job-42", `${name} id`);
    if (expectLabel) assert.equal(parsed.label, "Oak St", `${name} label`);
  }
});
