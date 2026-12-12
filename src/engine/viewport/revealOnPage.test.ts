import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bus } from "../../ipc/bus.ts";
import { useDocumentsStore } from "../../state/documentsStore.ts";
import { revealOnPage } from "./revealOnPage.ts";

/**
 * `revealOnPage` — the one door to `view:revealRect`.
 *
 * The owner's report (2026-10-03): Markups List ▸ Go to markup did nothing when the markup
 * was on another page. The viewport QUEUES a reveal aimed at a page that is not on screen, so
 * a sender that does not switch the page leaves it queued for ever. Four senders did not.
 */

const DOC = "reveal-doc";
function openDoc(page = 0) {
  useDocumentsStore.setState({
    documents: [{ id: DOC, name: "set.pdf", path: null, pageCount: 6, currentPage: page } as never],
    activeDocId: DOC,
  });
}
const currentPage = () => useDocumentsStore.getState().documents.find((d) => d.id === DOC)!.currentPage;

test("⛔ it switches to the target's page — and BEFORE the viewport hears the request", () => {
  openDoc(0);
  const seenAt: number[] = [];
  const off = bus.on("view:revealRect", (p) => void seenAt.push(p.page === currentPage() ? 1 : 0));
  try {
    revealOnPage({ docId: DOC, page: 4, rect: { minX: 1, minY: 2, maxX: 3, maxY: 4 }, mode: "center" });
  } finally {
    off();
  }
  assert.equal(currentPage(), 4, "the document is still on the page it was on — the reveal is queued for a page nobody is going to");
  // ⚠ The ORDER is the contract: the viewport reads its page when the event arrives, to choose
  // between applying the reveal and queueing it. Emitted first, it would always queue.
  assert.deepEqual(seenAt, [1], "the request reached the viewport before the page was switched");
});

test("a reveal on the page already showing changes no page and still asks", () => {
  openDoc(2);
  let asked = 0;
  const off = bus.on("view:revealRect", () => void asked++);
  try {
    revealOnPage({ docId: DOC, page: 2, mode: "fitPage" });
  } finally {
    off();
  }
  assert.equal(currentPage(), 2);
  assert.equal(asked, 1);
});

/* ── nobody else may send it ─────────────────────────────────────────────── */

const SRC = fileURLToPath(new URL("../..", import.meta.url));
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

test("⛔⛔ no product code sends `view:revealRect` itself — every sender goes through revealOnPage", () => {
  // Four of sixteen senders forgot the page switch, each silently: Go to markup, the Forms
  // panel, Search & Redact, File Attachments. A rule sixteen callers must each remember is a
  // rule four of them will not.
  const files = walk(SRC);
  assert.ok(files.length > 500, `the scan really walked the source (${files.length} files)`);
  // ⚠ A CALL, not a mention: `bus.emit(` followed by the event's name. Prose naming the event
  // (this repo's comments do, often) must not satisfy or trip it.
  const call = /bus\s*\.\s*emit\(\s*["']view:revealRect["']/;
  const offenders = files.filter((f) => !f.endsWith("viewport/revealOnPage.ts") && call.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders.map((f) => f.slice(SRC.length)), [], "these send the request without the page switch");
  // …and the one door really is one: the helper holds the only call.
  assert.ok(call.test(readFileSync(join(SRC, "engine/viewport/revealOnPage.ts"), "utf8")), "revealOnPage no longer emits it — the census above is then vacuous");
  // The senders exist: the population is not empty.
  const users = files.filter((f) => /\brevealOnPage\(/.test(readFileSync(f, "utf8")) && !f.endsWith("viewport/revealOnPage.ts"));
  assert.ok(users.length >= 9, `revealOnPage is called from ${users.length} files`);
});
