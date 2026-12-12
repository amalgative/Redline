import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VERSION } from "./version.ts";
import { EULA } from "./licensing/eula.ts";
import { redlineHost } from "./licensing/redlineHost.ts";
import { HelpDialog } from "./licensing/ui/HelpDialogs.tsx";

/**
 * ## REDLINE IS APACHE-2.0 — decided 2026-10-10, for all three applications
 *
 * What an Apache-2.0 release has to carry, in one place — Sequence's `apacheLicence.test.ts`,
 * the first of the three to move: the licence text EXACTLY, the `NOTICE` §4(d) points a
 * redistributor at, and the licence declared where package tooling reads it.
 * ⛔ AND FROM 0.7.5 THE APP SAYS SO — decided 2026-10-20: 0.7.5 ships open source, with the
 * agreement removed. The licence hub's record for Redline is open, so the compiled-in document is the
 * licence, nothing is shown at start-up, and the last two tests below hold the app to it: Help ▸
 * Licence shows LICENSE's bytes, and no "All rights reserved" is reachable (Sequence's, ported).
 * ⚠ The wording of `NOTICE` and `README.md` is not lawyer-reviewed.
 */
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

/** The ASF's own file, https://www.apache.org/licenses/LICENSE-2.0.txt — its well-known digest. */
const ASF_APACHE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

test("⛔⛔ LICENSE is the Apache License 2.0 BYTE FOR BYTE — the ASF's file", () => {
  const licence = read("LICENSE");
  assert.equal(createHash("sha256").update(licence, "utf8").digest("hex"), ASF_APACHE_SHA256, "LICENSE is not the ASF's Apache-2.0 file, unedited");
  assert.equal(Buffer.byteLength(licence, "utf8"), 11358);
});

test("⛔ NOTICE exists, names the product and its copyright, and points at the third-party notices (§4(d))", () => {
  assert.ok(existsSync(new URL("../NOTICE", import.meta.url)), "no NOTICE at the repository root");
  const notice = read("NOTICE");
  assert.match(notice, /^Amalgative Redline\nCopyright 2026 Amalgative LLC\n/);
  assert.match(notice, /src\/generated\/notices\.ts/);
  assert.match(notice, /Help > Acknowledgements/);
  assert.ok(existsSync(new URL("./generated/notices.ts", import.meta.url)), "NOTICE points at a file that does not exist");
});

test("⛔ the licence is declared where package tooling reads it — package.json and Cargo.toml — and package.json stays private", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.license, "Apache-2.0");
  assert.equal(pkg.private, true, "declaring a licence must not make the package publishable to npm");
  const cargo = read("src-tauri/Cargo.toml");
  const pkgSection = /^\[package\]\n([\s\S]*?)(?=^\[)/m.exec(cargo)?.[1] ?? "";
  assert.match(pkgSection, /^license = "Apache-2\.0"$/m, "Cargo.toml's [package] declares no Apache-2.0 licence");
});

test("README names the licence, the public repository and the trademark reservation", () => {
  const readme = read("README.md");
  assert.match(readme, /Apache License, Version 2\.0/);
  // The repository's name is derived, never spelled: in a public clone it is also the folder's
  // name, and `selfRepoName.test.ts` reads a spelled address as a path through it.
  const repo = VERSION.product.split(/\s+/).pop() ?? "";
  assert.ok(readme.includes(`https://github.com/amalgative/${repo}`), `README does not name github.com/amalgative/${repo}`);
  assert.match(readme, /section 6/);
});

test("⛔ Help ▸ Licence shows THOSE bytes — one source, the compiled-in licence the sync wrote LICENSE from", () => {
  assert.equal(EULA.kind, "open");
  assert.equal(EULA.spdx, "Apache-2.0");
  assert.equal(EULA.markdown, read("LICENSE"));
  const out = renderToStaticMarkup(createElement(HelpDialog, { kind: "eula", host: redlineHost, onClose: () => {} }));
  const pre = /<pre class="eula-plain">([\s\S]*?)<\/pre>/.exec(out)?.[1];
  assert.ok(pre, "the Licence dialog rendered no licence text");
  // React writes one extra newline after <pre> when the content starts with one; the browser drops it.
  const shown = pre.replace(/^\n/, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  assert.equal(shown, read("LICENSE"), "the dialog's text is not LICENSE's");
});

test("⛔⛔ no beta agreement is reachable: the compiled-in document is the licence, and About reserves no rights", () => {
  assert.equal(EULA.kind, "open");
  assert.doesNotMatch(EULA.markdown, /BETA TEST LICENSE AGREEMENT|All rights reserved/i);
  const about = renderToStaticMarkup(createElement(HelpDialog, { kind: "about", host: redlineHost, onClose: () => {} }));
  assert.doesNotMatch(about, /All rights reserved/i);
  assert.match(about, /Apache License 2\.0 \(Apache-2\.0\)/, "control: the About box rendered, and names the licence");
});
