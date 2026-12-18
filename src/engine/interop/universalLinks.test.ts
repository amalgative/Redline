import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCollabHandoffUrls,
  consumeCollabHandoffFromWindow,
  parseCollabHandoffUrl,
} from "./collabHandoff.ts";

const rootFile = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), "utf8");

describe("Universal Links & /open/sign handoff", () => {
  it("validates well-known AASA/assetlinks, Cloudflare headers/redirects, and macOS Entitlements.plist", () => {
    const aasa = JSON.parse(rootFile("public/.well-known/apple-app-site-association")) as {
      applinks: { details: { appIDs: string[]; components: { "/": string }[] }[] };
    };
    const paths = aasa.applinks.details[0]!.components.map((c) => c["/"]);
    assert.ok(paths.includes("/open/planroom*"));
    assert.ok(paths.includes("/open/huddle*"));
    assert.ok(paths.includes("/open/sign*"));

    const assetlinks = JSON.parse(rootFile("public/.well-known/assetlinks.json")) as { target: { package_name: string } }[];
    assert.equal(assetlinks[0]!.target.package_name, "com.amalgative.redline");

    const headers = rootFile("public/_headers");
    assert.match(headers, /apple-app-site-association/);
    assert.match(headers, /Content-Type:\s*application\/json/);

    const redirects = rootFile("public/_redirects");
    assert.match(redirects, /\/\.well-known\/\*/);
    assert.match(redirects, /\/open\/\*\s+\/index\.html\s+200/);
    assert.match(redirects, /\/sign\*\s+\/index\.html\s+200/);
    assert.match(redirects, /\/punch\*\s+\/index\.html\s+200/);

    const plist = rootFile("src-tauri/Entitlements.plist");
    assert.match(plist, /applinks:redline\.amalgative\.com/);
    assert.match(plist, /applinks:open\.amalgative\.com/);
  });

  it("round-trips /open/sign universal & custom-scheme URLs and strips window.location cleanly", () => {
    const built = buildCollabHandoffUrls({
      kind: "sign",
      server: "",
      code: "",
      reqId: "sr-999",
      signer: "arch@example.com",
    });
    assert.equal(built.webUrl, "https://redline.amalgative.com/open/sign?reqId=sr-999&signer=arch%40example.com");
    assert.equal(built.appUrl, "amalgative-redline://sign?reqId=sr-999&signer=arch%40example.com");

    const parsedWeb = parseCollabHandoffUrl(built.webUrl);
    assert.deepEqual(parsedWeb, {
      kind: "sign",
      server: "",
      code: "",
      reqId: "sr-999",
      signer: "arch@example.com",
    });
    assert.deepEqual(parseCollabHandoffUrl(built.appUrl), parsedWeb);

    // Simulate window.location for consumeCollabHandoffFromWindow
    let replacedUrl = "";
    const origWindow = globalThis.window;
    (globalThis as unknown as { window: unknown }).window = {
      location: {
        href: built.webUrl,
        protocol: "https:",
      },
      history: {
        replaceState: (_s: unknown, _t: string, url: string) => {
          replacedUrl = url;
        },
      },
    };
    try {
      const consumed = consumeCollabHandoffFromWindow();
      assert.equal(consumed?.kind, "sign");
      assert.equal(consumed?.reqId, "sr-999");
      assert.equal(consumed?.signer, "arch@example.com");
      assert.equal(consumed?.source, "web");
      assert.equal(replacedUrl, "/");
    } finally {
      (globalThis as unknown as { window: unknown }).window = origWindow;
    }
  });

  it("parses path-segment /open/:kind/:code web fallback URLs cleanly", () => {
    const h = parseCollabHandoffUrl("https://redline.amalgative.com/open/huddle/HUD-404?server=https%3A%2F%2Fsrv.example");
    assert.deepEqual(h, { kind: "huddle", server: "https://srv.example", code: "HUD-404" });

    const p = parseCollabHandoffUrl("https://redline.amalgative.com/open/planroom/PR-99?page=3");
    assert.deepEqual(p, { kind: "planroom", server: "", code: "PR-99", page: 2 });

    const s = parseCollabHandoffUrl("https://redline.amalgative.com/open/sign/req-77?signer=eng%40firm.example");
    assert.deepEqual(s, { kind: "sign", server: "", code: "", reqId: "req-77", signer: "eng@firm.example" });

    const pu = parseCollabHandoffUrl("https://redline.amalgative.com/open/punch/P-12?page=2&markupId=mk-5");
    assert.deepEqual(pu, { kind: "punch", server: "", code: "P-12", page: 1, markupId: "mk-5" });

    const puApp = parseCollabHandoffUrl("amalgative-redline://punch?markupId=mk-9&page=1");
    assert.deepEqual(puApp, { kind: "punch", server: "", code: "", page: 0, markupId: "mk-9" });

    const redlineOpen = parseCollabHandoffUrl("https://open.amalgative.com/redline/open/huddle/ABC-123");
    assert.deepEqual(redlineOpen, { kind: "huddle", server: "", code: "ABC-123" });
  });
});
