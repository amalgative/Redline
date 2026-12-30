import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

test("primary workspace landmarks and ARIA live regions are wired", () => {
  const menuBar = read("src/ui/MenuBar.tsx");
  assert.match(menuBar, /className="menubar-msgrow"\s+role=\{error \? "alert" : "status"\}\s+aria-live=\{error \? "assertive" : "polite"\}/);
  assert.match(menuBar, /<div className="menubar-msgrow" role="status" aria-live="polite">/);

  const app = read("src/ui/App.tsx");
  assert.match(app, /<main className="stage" aria-label="Document workspace">/);

  const statusBar = read("src/ui/StatusBar.tsx");
  assert.match(statusBar, /<footer className="statusbar" aria-label=\{t\("sb\.statusBarAria"\)\} ref=\{footerRef\}>/);
  const srLiveMatch = statusBar.match(/data-testid="status-sr-live"[\s\S]*?<\/span>/);
  assert.ok(srLiveMatch, "StatusBar must expose status-sr-live screen-reader region");
  assert.match(statusBar, /role="status"\s+aria-live="polite"\s+aria-atomic="true"\s+data-testid="status-sr-live"/);
  assert.doesNotMatch(srLiveMatch[0], /cursor\.(x|y)/, "status-sr-live must never spam cursor coordinates");

  const preflight = read("src/ui/PreflightDialog.tsx");
  assert.match(preflight, /\{error && <p className="hint warn" role="alert">\{error\}<\/p>\}/);
  assert.match(preflight, /\{busy && <p className="hint" role="status" aria-live="polite">\{progressText \|\| "Checking…"\}<\/p>\}/);
  assert.match(preflight, /<span className="hint" role="status" aria-live="polite">\s*<strong>\{describePreflight\(report\)\}<\/strong>/);
  assert.match(preflight, /\{fixNotice && <p className="hint" role="status" aria-live="polite">\{fixNotice\}<\/p>\}/);

  const printProd = read("src/ui/panels/PrintProductionPanel.tsx");
  assert.match(printProd, /<div className="pnl-note" role="status" aria-live="polite">\s*\{batchPdfaSummary\.convertedCount\}/);
  assert.match(printProd, /\{note && <p className="pnl-note" role="status" aria-live="polite">\{note\}<\/p>\}/);

  const search = read("src/ui/panels/SearchPanel.tsx");
  assert.match(search, /<span className="pnl-count" role="status" aria-live="polite">/);
  assert.match(search, /role="status"\s+aria-live="polite"\s+data-testid="search-preindex-badge"/);

  const fieldBar = read("src/ui/FieldQuickBar.tsx");
  assert.match(fieldBar, /role="toolbar"/);
  assert.match(fieldBar, /aria-label="Field quick actions"/);
  assert.match(fieldBar, /<span role="status" className="sr-only">/);

  const photoAnnotator = read("src/ui/PhotoAnnotatorDialog.tsx");
  assert.match(photoAnnotator, /role="dialog"/);
  assert.match(photoAnnotator, /aria-modal="true"/);
  assert.match(photoAnnotator, /aria-label=\{tr\("dlg\.photo\.title"\)\}/);
  assert.match(photoAnnotator, /role="status"\s+aria-live="polite"/);

  const voicePunch = read("src/ui/VoicePunchDialog.tsx");
  assert.match(voicePunch, /role="dialog"/);
  assert.match(voicePunch, /aria-modal="true"/);
  assert.match(voicePunch, /aria-label=\{tr\("dlg\.voicePunch\.title"\)\}/);
  assert.match(voicePunch, /role="status"\s+aria-live="polite"\s+data-testid="vp-status"/);

  const sets = read("src/ui/panels/SetsPanel.tsx");
  assert.match(sets, /role="status"\s+aria-live="polite"\s+data-testid="sets-preindex-status"/);

  const submittal = read("src/ui/SubmittalBuilderDialog.tsx");
  assert.match(submittal, /binderMode === "om-turnover" \? "Build O&M Turnover Binder" : tr\("submittal\.title"\)/);
  assert.match(submittal, /aria-label=\{dialogTitle\}/);
});
