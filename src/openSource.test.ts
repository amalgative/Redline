import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { redlineHost } from "./licensing/redlineHost.ts";
import { LicenseGate } from "./licensing/ui/LicenseGate.tsx";
import { HelpDialog } from "./licensing/ui/HelpDialogs.tsx";
import { LicensePanel } from "./licensing/ui/LicensePanel.tsx";
import { githubIssueUrl } from "./licensing/core/host.ts";
import * as version from "./version.ts";

/**
 * ## REDLINE IS OPEN SOURCE FROM 0.7.5 — decided 2026-10-20: 0.7.5 ships open source, with the
 * agreement removed (Apache-2.0 decided 2026-10-10 for all three applications)
 *
 * Nothing at all is shown at start-up: no agreement screen, no beta expiry. Help ▸ About, Help ▸
 * License… and Acknowledgements show the open-source licence and the third-party notices.
 *
 * The licensing module holds its own surfaces against a beta control in the licence hub
 * (`amalgative-support/licence/src/ui/open.render.test.ts`, and
 * `amalgative-support/licence/test-support/betaControl.ts` for the agreement path).
 * These hold the REDLINE end — the real host and the real vendored document — that the switch is
 * actually on here. Ported from Sequence's `openSource.test.ts`, which went first (0.6.4).
 *
 * ⚠ `react-dom/server` runs no effects, which is the point for the gate: a beta gate renders NOTHING
 * on its first render (it is waiting on a `license.json` read), so the application's markup on the
 * first render is the observable proof that start-up waits on no read and draws no overlay.
 */
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("⛔⛔ start-up shows the APPLICATION straight away — no overlay, no agreement, nothing read", () => {
  let reads = 0;
  const watched = { ...redlineHost, load: async () => (reads++, null) };
  const out = html(createElement(LicenseGate, { host: watched, children: createElement("div", { id: "app" }, "app") }));
  assert.equal(out, '<div id="app">app</div>', "the application, and nothing around it");
  assert.equal(reads, 0);
});

test("⛔⛔ Help ▸ About names the licence and its copyright, links to the licence and the notices, and never says 'expires'", () => {
  const out = text(html(createElement(HelpDialog, { kind: "about", host: redlineHost, onClose: () => {} })));
  assert.match(out, new RegExp(redlineHost.build.product));
  assert.match(out, new RegExp(version.VERSION.display));
  assert.match(out, /License Apache License 2\.0 \(Apache-2\.0\)/, "the licence row");
  assert.match(out, /Copyright © 2026 Amalgative LLC/);
  assert.match(out, /provided without warranty/);
  assert.match(out, /Read the license/);
  assert.match(out, /Acknowledgements/);
  assert.doesNotMatch(out, /expire|Agreement|All rights reserved/i);
});

test("⛔ Help ▸ License shows the licence text, with Save a copy; Settings ▸ License shows the licence, not acceptance", () => {
  const dialog = html(createElement(HelpDialog, { kind: "eula", host: redlineHost, onClose: () => {} }));
  assert.match(dialog, /<pre class="eula-plain">\s*Apache License\s+Version 2\.0, January 2004/);
  assert.match(text(dialog), /Save a copy/);
  assert.doesNotMatch(dialog, /lic-accepted|End User License Agreement/);
  const panel = text(html(createElement(LicensePanel, { host: redlineHost })));
  assert.match(panel, /License Apache License 2\.0 \(Apache-2\.0\)/);
  assert.match(panel, /Save a copy of the license…/);
  assert.doesNotMatch(panel, /expire|Status|accepted|Where this is stored/i);
});

test("⛔⛔ nothing Redline owns carries an expiry: version.json, version.ts, the host", () => {
  const vj = JSON.parse(read("version.json"));
  assert.equal("expiryDays" in vj, false, "version.json: expiryDays");
  assert.equal("betaWave" in vj, false, "version.json: betaWave");
  assert.equal("EXPIRES_AT_MS" in version, false, "version.ts still exports EXPIRES_AT_MS");
  assert.equal(redlineHost.build.expiresAtMs, null, "the host passes an expiry to the module");
});

test("⛔⛔ Help: the two support EMAILS first, then 'Open an Issue on GitHub…' with the public warning as its hover text", () => {
  // Decided 2026-10-10 for the family: both routes, email listed first. Redline's menu tree is built inside the
  // component, so this reads the source in order — the three labels, and the warning the item carries.
  const menu = read("src/ui/MenuBar.tsx");
  const at = (s: string) => menu.indexOf(s);
  assert.ok(at('label: "Report an Issue…"') > 0 && at('label: "Request a Feature…"') > 0, "the two email items moved");
  assert.ok(at("DEFAULT_REPORT_TEXT.openIssueOnGitHub") > at('label: "Request a Feature…"'), "Open an Issue on GitHub… is not after the emails");
  assert.match(menu, /title: DEFAULT_REPORT_TEXT\.githubIsPublic/, "the GitHub item lost its public warning");
  // ...and the URL it opens is the record's repository, with this build prefilled.
  const url = githubIssueUrl(redlineHost.build, redlineHost.eula);
  assert.ok(url?.startsWith("https://github.com/amalgative/Redline/issues/new?"), `got ${url}`);
});

test("⚠ the Help menu entry reads 'License…' (one spelling family-wide, 2026-10-13), never the agreement's name", () => {
  const menu = read("src/ui/MenuBar.tsx");
  assert.match(menu, /\{ label: "License…", separatorBefore: true, action: \(\) => setHelpDialog\("eula"\) \}/);
  assert.doesNotMatch(menu, /End User Licen[cs]e Agreement/);
});
