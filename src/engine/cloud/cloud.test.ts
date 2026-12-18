import assert from "node:assert/strict";
import { test } from "node:test";
import { CloudConnectionSchema } from "../settings/subSchemas";
import {
  clearMemoryCloudSecrets,
  cloudDisplayPath,
  formatCloudPath,
  isCloudPath,
  listCloudDirectory,
  parentCloudDirectory,
  parseCloudPath,
  readCloudBytes,
  setCloudSecret,
  writeCloudBytes,
} from "./registry";
import { signS3Request, parseS3ListXml } from "./s3";
import { parseWebDavMultistatus } from "./webdav";
import type { CloudConnectionConfig } from "./types";

test("cloud URI formatting, parsing, parent resolution, and display formatting", () => {
  const uri = formatCloudPath("conn-1", "/Drawings/Floor 1.pdf");
  assert.equal(isCloudPath(uri), true);
  assert.equal(isCloudPath("/local/file.pdf"), false);
  assert.deepEqual(parseCloudPath(uri), { connId: "conn-1", remotePath: "/Drawings/Floor 1.pdf" });
  assert.equal(parentCloudDirectory(uri), "cloud:conn-1/Drawings");
  assert.equal(parentCloudDirectory("cloud:conn-1/Drawings"), "cloud:conn-1/");
  assert.equal(parentCloudDirectory("cloud:conn-1/"), null);

  const conns: CloudConnectionConfig[] = [{ id: "conn-1", name: "Project SharePoint", kind: "onedrive" }];
  assert.equal(cloudDisplayPath(uri, conns), "Project SharePoint:/Drawings/Floor 1.pdf");
});

test("CloudConnectionSchema strips secret tokens and passwords", () => {
  const parsed = CloudConnectionSchema.parse({
    id: "c1",
    name: "Nextcloud",
    kind: "webdav",
    baseUrl: "https://dav.example.com",
    username: "alice",
    password: "secret-password",
    token: "secret-token",
    secretAccessKey: "aws-secret",
  }) as Record<string, unknown>;
  assert.equal(parsed.id, "c1");
  assert.equal(parsed.password, undefined);
  assert.equal(parsed.token, undefined);
  assert.equal(parsed.secretAccessKey, undefined);
});

test("WebDAV multistatus parsing skips self, ignores non-PDF files, and sorts dirs first", () => {
  const xml = `<?xml version="1.0"?>
  <d:multistatus xmlns:d="DAV:">
    <d:response>
      <d:href>/remote.php/dav/files/alice/Set/</d:href>
      <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
    </d:response>
    <d:response>
      <d:href>/remote.php/dav/files/alice/Set/notes.txt</d:href>
      <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>400</d:getcontentlength></d:prop></d:propstat>
    </d:response>
    <d:response>
      <d:href>/remote.php/dav/files/alice/Set/A-101.pdf</d:href>
      <d:propstat><d:prop><d:resourcetype/><d:getcontentlength>12345</d:getcontentlength><d:getetag>"v1"</d:getetag></d:prop></d:propstat>
    </d:response>
    <d:response>
      <d:href>/remote.php/dav/files/alice/Set/Details/</d:href>
      <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
    </d:response>
  </d:multistatus>`;

  const entries = parseWebDavMultistatus(xml, "https://cloud.test/remote.php/dav/files/alice", "/Set");
  assert.deepEqual(
    entries.map((e) => ({ name: e.name, isDir: e.isDir, path: e.path })),
    [
      { name: "Details", isDir: true, path: "/Set/Details" },
      { name: "A-101.pdf", isDir: false, path: "/Set/A-101.pdf" },
    ],
  );
  assert.equal(entries[1]?.etag, '"v1"');
});

test("WebDAV read & ETag-guarded write via registry surface ETag mismatch cleanly", async () => {
  clearMemoryCloudSecrets();
  const conn: CloudConnectionConfig = { id: "dav1", name: "DAV", kind: "webdav", baseUrl: "https://dav.test", username: "u" };
  setCloudSecret("dav1", { password: "p" }, false);
  const calls: { method: string; ifMatch?: string | null }[] = [];

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", ifMatch: h.get("If-Match") });
    if (init?.method === "PUT") {
      return new Response(null, { status: 412, statusText: "Precondition Failed" });
    }
    return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
      status: 200,
      headers: { ETag: '"etag-1"' },
    });
  }) as typeof fetch;

  const uri = formatCloudPath("dav1", "/Sheet.pdf");
  const buf = await readCloudBytes(uri, { connections: [conn], fetchImpl: mockFetch });
  assert.equal(buf.byteLength, 5);
  await assert.rejects(
    writeCloudBytes(uri, new Uint8Array([1, 2, 3]), "application/pdf", { connections: [conn], fetchImpl: mockFetch }),
    /ETag mismatch/i,
  );
  assert.equal(calls[1]?.ifMatch, '"etag-1"');
});

test("S3 SigV4 signing produces valid AWS4-HMAC-SHA256 Authorization header and parses ListObjectsV2 XML", async () => {
  const signed = await signS3Request({
    method: "GET",
    url: "https://s3.amazonaws.com/my-bucket?list-type=2&delimiter=%2F",
    region: "us-east-1",
    accessKeyId: "TESTACCESSKEYID12345",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    payload: "",
    now: new Date("2026-12-16T00:00:00Z"),
  });
  assert.match(
    signed.headers.Authorization ?? "",
    /^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID12345\/20261216\/us-east-1\/s3\/aws4_request, SignedHeaders=.*, Signature=[0-9a-f]{64}$/,
  );

  const s3Xml = `<ListBucketResult>
    <CommonPrefixes><Prefix>IFC/</Prefix></CommonPrefixes>
    <Contents><Key>Plan.pdf</Key><Size>9000</Size><ETag>&quot;abc&quot;</ETag></Contents>
    <Contents><Key>ignore.csv</Key><Size>120</Size></Contents>
  </ListBucketResult>`;
  const rows = parseS3ListXml(s3Xml, "");
  assert.deepEqual(rows.map((r) => [r.name, r.isDir, r.path]), [
    ["IFC", true, "/IFC"],
    ["Plan.pdf", false, "/Plan.pdf"],
  ]);
});

test("OAuth REST providers (Google Drive, OneDrive, Dropbox, Procore, ACC) normalize listings cleanly", async () => {
  const mkFetch = (payload: unknown) =>
    (async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

  const gd = await listCloudDirectory(formatCloudPath("g1", "/"), {
    connections: [{ id: "g1", name: "Drive", kind: "gdrive" }],
    secret: { token: "tok" },
    fetchImpl: mkFetch({
      files: [
        { id: "f1", name: "Specs.pdf", mimeType: "application/pdf", size: "2048" },
        { id: "d1", name: "Arch", mimeType: "application/vnd.google-apps.folder" },
      ],
    }),
  });
  assert.deepEqual(gd.map((r) => [r.name, r.isDir]), [["Arch", true], ["Specs.pdf", false]]);

  const od = await listCloudDirectory(formatCloudPath("o1", "/"), {
    connections: [{ id: "o1", name: "OneDrive", kind: "onedrive" }],
    secret: { token: "tok" },
    fetchImpl: mkFetch({ value: [{ id: "1", name: "S-01.pdf", size: 5000 }] }),
  });
  assert.equal(od[0]?.name, "S-01.pdf");

  const dbx = await listCloudDirectory(formatCloudPath("d1", "/"), {
    connections: [{ id: "d1", name: "Dropbox", kind: "dropbox" }],
    secret: { token: "tok" },
    fetchImpl: mkFetch({ entries: [{ ".tag": "file", name: "Bid.pdf", path_display: "/Bid.pdf", size: 99 }] }),
  });
  assert.equal(dbx[0]?.path, "cloud:d1/Bid.pdf");

  const pro = await listCloudDirectory(formatCloudPath("p1", "/"), {
    connections: [{ id: "p1", name: "Procore", kind: "procore", projectId: "42" }],
    secret: { token: "tok" },
    fetchImpl: mkFetch({ folders: [{ id: 10, name: "Permits" }], files: [{ id: 20, name: "A1.pdf", size: 12 }] }),
  });
  assert.deepEqual(pro.map((r) => r.name), ["Permits", "A1.pdf"]);

  const acc = await listCloudDirectory(formatCloudPath("a1", "/"), {
    connections: [{ id: "a1", name: "ACC", kind: "acc", projectId: "b.123" }],
    secret: { token: "tok" },
    fetchImpl: mkFetch({
      data: [
        { id: "urn:1", type: "folders", attributes: { displayName: "Structural" } },
        { id: "urn:2", type: "items", attributes: { displayName: "S1.pdf", storageSize: 77 } },
      ],
    }),
  });
  assert.deepEqual(acc.map((r) => r.name), ["Structural", "S1.pdf"]);
});

test("Box connector lists folders/docs, downloads bytes with ETag, and enforces If-Match 412 conflict check", async () => {
  clearMemoryCloudSecrets();
  const conn: CloudConnectionConfig = { id: "box1", name: "Box CDE", kind: "box", baseUrl: "https://box.test/2.0" };
  const calls: { url: string; method: string; ifMatch: string | null }[] = [];
  const boxFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? "GET", ifMatch: h.get("If-Match") });
    if (u.endsWith("/items?fields=id,name,type,size,etag,modified_at&limit=1000")) {
      return new Response(
        JSON.stringify({
          entries: [
            { id: "10", name: "Submittals", type: "folder" },
            { id: "20", name: "M-101.pdf", type: "file", size: 4096, etag: "rev3" },
            { id: "30", name: "notes.docx", type: "file", size: 120 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (init?.method === "POST") {
      return new Response(null, { status: 412, statusText: "Precondition Failed" });
    }
    return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
      status: 200,
      headers: { ETag: '"rev3"' },
    });
  }) as typeof fetch;

  const list = await listCloudDirectory(formatCloudPath("box1", "/"), {
    connections: [conn],
    secret: { token: "box-tok" },
    fetchImpl: boxFetch,
  });
  assert.deepEqual(
    list.map((e) => [e.name, e.isDir, e.path]),
    [
      ["Submittals", true, "cloud:box1/folder:10"],
      ["M-101.pdf", false, "cloud:box1/file:20"],
    ],
  );

  const fileUri = list[1]!.path;
  const buf = await readCloudBytes(fileUri, { connections: [conn], secret: { token: "box-tok" }, fetchImpl: boxFetch });
  assert.equal(buf.byteLength, 4);
  await assert.rejects(
    writeCloudBytes(fileUri, new Uint8Array([1, 2, 3]), "application/pdf", {
      connections: [conn],
      secret: { token: "box-tok" },
      fetchImpl: boxFetch,
    }),
    /ETag mismatch/i,
  );
  assert.equal(calls[calls.length - 1]?.ifMatch, '"rev3"');
});

test("ProjectWise WSG and iTwin Storage connectors list, read, and validate schema metadata cleanly", async () => {
  const parsed = CloudConnectionSchema.parse({
    id: "pw1",
    name: "PW WSG",
    kind: "projectwise",
    baseUrl: "https://pw.test/ws/v2.8",
    projectId: "ds-1",
    token: "drop-me",
  }) as Record<string, unknown>;
  assert.equal(parsed.kind, "projectwise");
  assert.equal(parsed.token, undefined);

  const wsgConn: CloudConnectionConfig = {
    id: "pw1",
    name: "PW WSG",
    kind: "projectwise",
    baseUrl: "https://pw.test/ws/v2.8",
    projectId: "ds-1",
  };
  const wsgFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/PW_WSG/Project")) {
      return new Response(JSON.stringify({ instances: [{ instanceId: "g-dir", properties: { Name: "Civil" } }] }), { status: 200 });
    }
    if (u.includes("/PW_WSG/Document?")) {
      return new Response(
        JSON.stringify({ instances: [{ instanceId: "g-doc", properties: { FileName: "C-101.pdf", FileSize: 8192 } }] }),
        { status: 200 },
      );
    }
    return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), { status: 200, headers: { ETag: '"pw-v1"' } });
  }) as typeof fetch;

  const entries = await listCloudDirectory(formatCloudPath("pw1", "/"), {
    connections: [wsgConn],
    secret: { token: "pw-tok" },
    fetchImpl: wsgFetch,
  });
  assert.deepEqual(entries.map((e) => [e.name, e.isDir, e.path]), [
    ["Civil", true, "cloud:pw1/folder:g-dir"],
    ["C-101.pdf", false, "cloud:pw1/file:g-doc"],
  ]);
  const bytes = await readCloudBytes(entries[1]!.path, {
    connections: [wsgConn],
    secret: { token: "pw-tok" },
    fetchImpl: wsgFetch,
  });
  assert.equal(bytes.byteLength, 5);

  const itwinConn: CloudConnectionConfig = {
    id: "pw2",
    name: "iTwin",
    kind: "projectwise",
    baseUrl: "https://api.bentley.com/storage",
    projectId: "itwin-99",
  };
  const itwinEntries = await listCloudDirectory(formatCloudPath("pw2", "/"), {
    connections: [itwinConn],
    secret: { token: "itwin-tok" },
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          items: [
            { id: "fld-1", type: "folder", displayName: "Bridges" },
            { id: "fil-1", type: "file", displayName: "S-201.pdf", size: 512 },
          ],
        }),
        { status: 200 },
      )) as typeof fetch,
  });
  assert.deepEqual(itwinEntries.map((e) => e.name), ["Bridges", "S-201.pdf"]);
});
