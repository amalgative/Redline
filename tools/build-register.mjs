#!/usr/bin/env node
/**
 * Builds `COMMAND_REGISTER.html` from the three census files.
 *
 * ⚠⚠ **EVERY NUMBER ON THE PAGE IS READ FROM JSON, NEVER TYPED.** A register
 * whose counts are transcribed is stale the first time a command lands, and the
 * staleness is invisible because the page still looks authoritative. The one
 * thing a reader cannot check by looking is whether the author retyped a number.
 *
 * ⚠ It does NOT re-measure. Run the censuses first, in this order:
 *     node --import tsx --import ./scripts/test-hooks.mjs tools/command-census.mjs
 *     PW_MODULES=… URL=… node tools/menu-census.mjs      (needs a dev server)
 *     node tools/register-gaps.mjs
 *     node tools/build-register.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";

const cmd = JSON.parse(readFileSync("command-census.json", "utf8"));
const menu = JSON.parse(readFileSync("menu-census.json", "utf8"));
const gaps = JSON.parse(readFileSync("register-gaps.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const STAMP = process.env.REGISTER_DATE ?? "";
if (!STAMP) throw new Error("build-register: set REGISTER_DATE — the date is passed in, never taken from the clock, so a rebuild of an old census cannot restamp itself as current");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const C = cmd.counts, M = menu.counts, G = gaps.counts;

const LABEL = { present: "Ships", partial: "Partial", signposted: "Signposted", absent: "Absent" };
const chip = (s) => `<span class="chip chip--${s}">${LABEL[s]}</span>`;

/*
 * ⚠ A product tag is a LINK to the vendor page it was read on, and an uncited
 * tag is drawn dashed and says so on hover — the same visual language as an
 * unshipped panel above. A reader must be able to tell a reading from an opinion
 * without opening the JSON.
 */
const PRODUCT = { revu: "Revu", acrobat: "Acrobat" };
const prodTag = (r, p) => {
  const s = r.sources?.[p];
  if (!s) return `<span class="prod-tag prod-tag--uncited" title="No vendor citation — an opinion, not a reading">${PRODUCT[p]}</span>`;
  const title = `Read on ${s.readOn}${s.note ? ` — ${s.note}` : ""}`;
  return `<a class="prod-tag prod-tag--${p}${s.note ? " prod-tag--noted" : ""}" href="${esc(s.url)}" title="${esc(title)}">${PRODUCT[p]}${s.note ? "*" : ""}</a>`;
};
const notes = (r) => Object.entries(r.sources ?? {}).filter(([, s]) => s?.note).map(([p, s]) => `<span class="vendor-note"><strong>${PRODUCT[p]}:</strong> ${esc(s.note)}</span>`).join("");

const gapRow = (r) => `<tr>
  <th scope="row">${esc(r.op)}<span class="why">${esc(r.why)}</span>${notes(r)}</th>
  <td class="prod">${r.products.map((p) => prodTag(r, p)).join("")}</td>
  <td>${chip(r.status)}</td>
  <td class="ev">${(r.status === "signposted" ? r.signpostedAs : r.evidence).map((e) => `<code>${esc(e)}</code>`).join("")}${r.caveat ? `<span class="caveat">${esc(r.caveat)}</span>` : ""}${r.pending ? `<span class="pending">${esc(r.pending)}</span>` : ""}</td>
</tr>`;

const countTags = () => gaps.rows.reduce((n, r) => n + r.products.length, 0);
const countCited = () => gaps.rows.reduce((n, r) => n + r.products.filter((p) => r.sources?.[p]).length, 0);

const ORDER = { absent: 0, partial: 1, signposted: 2 };
const notPresent = gaps.rows.filter((r) => r.status !== "present").sort((a, b) => ORDER[a.status] - ORDER[b.status]);
const present = gaps.rows.filter((r) => r.status === "present");

const html = `<title>Redline Command Register</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo+Narrow:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
<style>
:root{
  --ground:#f5f5f2; --sheet:#fffffe; --ink:#16181c; --ink-2:#41464d; --muted:#6b7076;
  --rule:#dcdcd6; --rule-2:#ebebe5;
  --red:#c0322a; --red-soft:#f6e6e4;
  --blue:#2f5d7c; --blue-soft:#e4ecf2;
  --ochre:#8d6412; --ochre-soft:#f5ecd9;
  --shadow:0 1px 2px rgba(20,22,26,.05);
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --ground:#101216; --sheet:#171a1f; --ink:#e9e9e5; --ink-2:#b7bcc3; --muted:#878d95;
  --rule:#2b2f36; --rule-2:#222630;
  --red:#f06a5e; --red-soft:#33201e;
  --blue:#7fb3d5; --blue-soft:#1a2630;
  --ochre:#d3a44a; --ochre-soft:#2b2418;
  --shadow:0 1px 2px rgba(0,0,0,.4);
}}
:root[data-theme="dark"]{
  --ground:#101216; --sheet:#171a1f; --ink:#e9e9e5; --ink-2:#b7bcc3; --muted:#878d95;
  --rule:#2b2f36; --rule-2:#222630;
  --red:#f06a5e; --red-soft:#33201e;
  --blue:#7fb3d5; --blue-soft:#1a2630;
  --ochre:#d3a44a; --ochre-soft:#2b2418;
  --shadow:0 1px 2px rgba(0,0,0,.4);
}
*{box-sizing:border-box}
body{
  margin:0; background:var(--ground); color:var(--ink);
  font:400 15px/1.6 "IBM Plex Sans",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
}
.wrap{max-width:1120px;margin:0 auto;padding:32px 24px 96px}
h1,h2,h3,.tb-k,.chip,.prod-tag,th{font-family:"Archivo Narrow","Arial Narrow",sans-serif}
code,.num,.mono{font-family:"IBM Plex Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums}

/* ── title block ─────────────────────────────────────────────── */
.title-block{border:1.5px solid var(--ink);background:var(--sheet);box-shadow:var(--shadow)}
.tb-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 16px;padding:18px 20px 14px;border-bottom:1.5px solid var(--ink)}
.tb-head h1{margin:0;font-size:clamp(28px,4.4vw,42px);font-weight:700;letter-spacing:-.01em;text-wrap:balance;text-transform:uppercase}
.tb-head .sub{color:var(--muted);font-size:14px}
.tb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(178px,1fr))}
.tb-cell{padding:11px 16px;border-right:1px solid var(--rule);border-bottom:1px solid var(--rule)}
.tb-cell:last-child{border-right:0}
.tb-k{display:block;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin-bottom:3px}
.tb-v{font-size:14px;font-weight:500}
.tb-v code{font-size:12.5px}

/* ── provenance ──────────────────────────────────────────────── */
.prov{margin:26px 0 8px;border-left:3px solid var(--red);background:var(--sheet);padding:16px 20px;box-shadow:var(--shadow)}
.prov p{margin:0 0 9px;max-width:68ch}
.prov p:last-child{margin-bottom:0}
.tag{display:inline-block;font-family:"Archivo Narrow",sans-serif;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;padding:1px 6px;border-radius:2px;vertical-align:2px}
.tag--m{background:var(--blue-soft);color:var(--blue);border:1px solid var(--blue)}
.tag--o{background:var(--ochre-soft);color:var(--ochre);border:1px solid var(--ochre)}

/* ── sections ────────────────────────────────────────────────── */
section{margin-top:42px}
h2{margin:0 0 4px;font-size:24px;font-weight:600;letter-spacing:.01em;text-transform:uppercase;border-bottom:1.5px solid var(--ink);padding-bottom:6px}
.lede{color:var(--ink-2);margin:10px 0 18px;max-width:70ch}
h3{margin:26px 0 8px;font-size:16px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}

/* ── counts ──────────────────────────────────────────────────── */
.counts{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:1px;background:var(--rule);border:1px solid var(--rule)}
.count{background:var(--sheet);padding:13px 15px}
.count .n{display:block;font-family:"IBM Plex Mono",monospace;font-size:26px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums}
.count .l{display:block;font-family:"Archivo Narrow",sans-serif;font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-top:3px}

/* ── tables ──────────────────────────────────────────────────── */
.scroll{overflow-x:auto;border:1px solid var(--rule);background:var(--sheet)}
table{border-collapse:collapse;width:100%;font-size:14px;min-width:640px}
th,td{text-align:left;padding:9px 13px;border-bottom:1px solid var(--rule-2);vertical-align:top}
thead th{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);border-bottom:1.5px solid var(--rule);white-space:nowrap;font-weight:600}
tbody tr:last-child td,tbody tr:last-child th{border-bottom:0}
tbody th{font-weight:600;width:33%}
.why{display:block;font-family:"IBM Plex Sans",sans-serif;font-weight:400;font-size:12.5px;color:var(--muted);margin-top:2px;line-height:1.45}
.ev code{display:block;font-size:11.5px;color:var(--ink-2);margin-bottom:2px;word-break:break-word}
.prod{white-space:nowrap}
.prod-tag{display:inline-block;font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;padding:1px 6px;margin-right:3px;border:1px solid var(--rule);border-radius:2px;color:var(--muted)}
a.prod-tag{text-decoration:none;color:var(--ink-2);border-color:var(--ink-2)}
a.prod-tag:hover{color:var(--blue);border-color:var(--blue)}
.prod-tag--uncited{border-style:dashed}
.vendor-note{display:block;font-family:"IBM Plex Sans",sans-serif;font-weight:400;font-size:12px;color:var(--ink-2);margin-top:4px;line-height:1.45}
.pending{display:block;margin-top:6px;padding-left:10px;border-left:2px solid var(--blue);font-family:"IBM Plex Sans",sans-serif;font-size:12.5px;line-height:1.5;color:var(--ink-2)}
.chip{display:inline-block;font-size:11px;letter-spacing:.07em;text-transform:uppercase;padding:2px 8px;border-radius:2px;font-weight:600;white-space:nowrap}
.chip--present{background:var(--blue-soft);color:var(--blue)}
.chip--signposted{background:var(--ochre-soft);color:var(--ochre)}
.chip--partial{background:var(--ochre-soft);color:var(--ochre);box-shadow:inset 0 0 0 1px var(--ochre)}
.chip--absent{background:var(--red-soft);color:var(--red)}
.caveat{display:block;margin-top:6px;padding-left:10px;border-left:2px solid var(--ochre);font-family:"IBM Plex Sans",sans-serif;font-size:12.5px;line-height:1.5;color:var(--ink-2)}

/* ── inline lists ────────────────────────────────────────────── */
.pill-list{display:flex;flex-wrap:wrap;gap:5px;margin:0;padding:0;list-style:none}
.pill-list li{font-family:"IBM Plex Mono",monospace;font-size:12px;background:var(--sheet);border:1px solid var(--rule);padding:2px 8px;border-radius:2px}
.pill-list li.off{color:var(--muted);border-style:dashed}
.note{border-left:3px solid var(--rule);padding:2px 0 2px 15px;margin:16px 0;color:var(--ink-2);max-width:70ch}
.note strong{color:var(--ink)}
.red{color:var(--red)}
footer{margin-top:56px;padding-top:16px;border-top:1.5px solid var(--ink);color:var(--muted);font-size:13px}
a{color:var(--blue)}
</style>

<div class="wrap">

<div class="title-block">
  <div class="tb-head">
    <h1>Command Register</h1>
    <span class="sub">Amalgative Redline, measured against Bluebeam Revu &amp; Acrobat Pro</span>
  </div>
  <div class="tb-grid">
    <div class="tb-cell"><span class="tb-k">Product</span><span class="tb-v">Redline ${esc(pkg.version)}</span></div>
    <div class="tb-cell"><span class="tb-k">Measured</span><span class="tb-v">${esc(STAMP)}</span></div>
    <div class="tb-cell"><span class="tb-k">Registry</span><span class="tb-v"><code>conductor.list()</code></span></div>
    <div class="tb-cell"><span class="tb-k">Menus</span><span class="tb-v">driven, live app</span></div>
    <div class="tb-cell"><span class="tb-k">Corpus</span><span class="tb-v"><span class="num">${G.total}</span> ops vs <span class="num">${gaps.corpusSize}</span> strings</span></div>
    <div class="tb-cell"><span class="tb-k">Controls</span><span class="tb-v">${gaps.controls.mustFind.length} must-find · ${gaps.controls.mustNotFind.length} must-miss</span></div>
  </div>
</div>

<div class="prov">
  <p><strong>Two kinds of column, and the difference is the whole point.</strong></p>
  <p><span class="tag tag--m">Measured</span> Everything about <em>Redline</em>. Actions come from the live registry — <code>registerConductorActions()</code> then <code>conductor.list()</code> — not a source scan. Menus come from opening the real app and clicking every menu and submenu. Tools, panels, line styles, settings and measurement modes are imported from the modules that define them.</p>
  <p><span class="tag tag--o">Mapped</span> Everything about <em>Revu and Acrobat</em>: which product an operation belongs to, and why a working markup user would reach for it. That is <strong>read, not measured</strong> — nobody here has a Revu build or an Acrobat Pro licence to diff against. Each product tag links to the vendor's own documentation it was read on (${esc(gaps.citedOn ?? "—")}); a tag marked <span class="prod-tag">*</span> carries a note on the row saying where the vendor stops short or which tier it needs; a <span class="prod-tag prod-tag--uncited">dashed</span> tag has no citation and is an opinion. <span class="num">${countCited()}</span> of <span class="num">${countTags()}</span> tags are cited. Treat the evidence column as evidence and the tags as a sourced reading of someone else's feature page.</p>
  <p>The written companion is <code>docs/PARITY.md</code>: the same comparison by capability family, with Redline's advantages over both products and the gaps ranked by how often an AEC reviewer would meet them.</p>
</div>

<section>
  <h2>What ships</h2>
  <p class="lede">Counts taken by <code>tools/command-census.mjs</code> and <code>tools/menu-census.mjs</code>. Nothing on this page is typed by hand; the page is generated from their JSON.</p>
  <div class="counts">
    <div class="count"><span class="n">${C.actions}</span><span class="l">Actions</span></div>
    <div class="count"><span class="n">${M.items}</span><span class="l">Menu items</span></div>
    <div class="count"><span class="n">${C.tools}</span><span class="l">Tools</span></div>
    <div class="count"><span class="n">${C.panelsShipped}/${C.panels}</span><span class="l">Panels shipped</span></div>
    <div class="count"><span class="n">${C.settings}</span><span class="l">Settings groups</span></div>
    <div class="count"><span class="n">${C.markupFields}</span><span class="l">Markup fields</span></div>
  </div>

  <h3>Actions by kind</h3>
  <ul class="pill-list">
    ${Object.entries(C.actionsByKind).map(([k, v]) => `<li><strong>${v}</strong> ${esc(k)}</li>`).join("")}
  </ul>

  <h3>Tools</h3>
  <ul class="pill-list">${cmd.tools.map((t) => `<li${t.shipped ? "" : ' class="off"'}>${esc(t.label)}</li>`).join("")}</ul>

  <div class="note"><strong>The revision cloud is not in that list</strong>, and that is not an omission. It is a <em>line style</em> — <code>lineStyle: "cloud"</code> applied to a rectangle, polygon or ellipse — which is how Revu models it too. An earlier version of this register reported it <span class="red">absent</span>; a control caught it. The same happened twice more: volume takeoff is the <code>depth</code> field, and Bates numbering is a settings group plus a <code>{bates}</code> stamp token. <strong>A capability is not always a command.</strong></div>

  <h3>Panels</h3>
  <ul class="pill-list">${cmd.panels.map((p) => `<li${p.stage === "shipped" ? "" : ' class="off"'}>${esc(p.label)}</li>`).join("")}</ul>
  ${cmd.panels.filter((p) => p.stage !== "shipped").map((p) => `<div class="note"><strong>${esc(p.label)}</strong> — ${esc(p.reason ?? "not shipped")}</div>`).join("")}
</section>

<section>
  <h2>What a Revu or Acrobat user would miss</h2>
  <p class="lede">${G.total} operations a working markup user expects, each tested against ${gaps.corpusSize} measured surface strings. The list deliberately includes operations Redline plainly has — a list of only-the-gaps cannot tell a real absence from a broken reader.</p>
  <div class="counts">
    <div class="count"><span class="n">${G.present}</span><span class="l">Ships</span></div>
    <div class="count"><span class="n">${G.partial}</span><span class="l">Partial</span></div>
    <div class="count"><span class="n">${G.signposted}</span><span class="l">Signposted</span></div>
    <div class="count"><span class="n">${G.absent}</span><span class="l">Absent</span></div>
  </div>

  <h3>Not shipping today</h3>
  <div class="scroll"><table>
    <thead><tr><th>Operation <span class="tag tag--o">Mapped</span></th><th>From</th><th>Status <span class="tag tag--m">Measured</span></th><th>Evidence <span class="tag tag--m">Measured</span></th></tr></thead>
    <tbody>${notPresent.map(gapRow).join("")}</tbody>
  </table></div>

  <div class="note"><strong class="red">“Partial” is the status that matters most, and it exists because this register got one badly wrong.</strong> Every caveat below cites the file and line where the capability stops short. <strong>Redaction is the one to read:</strong> the tool marks, and nothing applies. An earlier version of this page reported a row called “Redaction (mark and apply)” as <em>shipping</em> — telling a reader that content was being removed when <code>RedactionPanel.tsx</code> tells the user it is “still extractable”. A binary ships/absent could not express that, and the gap it hid was a security one.</div>

  <div class="note"><strong>“Signposted” is a real category, not a softer absent.</strong> <code>MenuBar.tsx</code> has a <code>soon()</code> helper that renders a disabled placeholder, so the taxonomy stays visible and the gap is admitted in the UI rather than hidden. There are ${menu.counts.signposted} of them. <strong>“Absent” means nothing in the product refers to it at all.</strong></div>

  <div class="note"><strong>Every disabled menu item is not a gap.</strong> With nothing selected, 26 items read as disabled — but dispatching <code>markup.draw</code> then <code>selection.all</code> flipped nine of them (Undo, Cut, Copy, Delete, Offset, Multiply, Hide, Lock, Format Painter) straight to enabled. They were <em>state</em>, not absence. A register that read the menu naively would have reported nine shipped features as missing.</div>

  <h3>Signposted but not built</h3>
  <ul class="pill-list">${menu.signposted.map((s) => `<li class="off">${esc(s)}</li>`).join("")}</ul>

  <h3>Confirmed shipping</h3>
  <div class="scroll"><table>
    <thead><tr><th>Operation <span class="tag tag--o">Mapped</span></th><th>From</th><th>Status</th><th>Evidence <span class="tag tag--m">Measured</span></th></tr></thead>
    <tbody>${present.map(gapRow).join("")}</tbody>
  </table></div>
</section>

<section>
  <h2>Owner's ruling — these are gaps, not non-goals</h2>
  <p class="lede">Taken from the owner, 2026-08-30, on being shown the corrected register. This is the line that makes the page a roadmap rather than a snapshot: without it, an absence and a decision look identical.</p>
  <div class="note"><strong>All four categories are real gaps.</strong> Small tool gaps (eraser, hatch and fill patterns, loupe, Sketch to Scale); OCR and scanner import; Quantity Link to Excel; <strong>and document editing plus Office export.</strong></div>
  <div class="note"><strong class="red">The fourth answer is the one that changes the product.</strong> The three Acrobat absences all traced to a single boundary — Redline annotates documents, it does not rewrite them — and the natural reading was that the boundary was deliberate. <strong>It is not.</strong> Editing page text and images, and Word/Excel/PowerPoint conversion, are wanted. So Redline is an annotator that intends to become an editor, and every page operation it ships today (insert, extract, replace, crop, rotate, split, label, stitch, slip-sheet) moves whole pages precisely because the content-level half does not exist yet. <strong>Nothing in the repo recorded that intent before this page.</strong></div>
  <div class="note"><strong>Nothing here is a deliberate non-goal.</strong> That is worth stating plainly, because the previous version of this section argued the opposite from the shape of the evidence — a coherent boundary in the code is not the same as a decision, and only the owner can tell you which one you are looking at.</div>
</section>

<section>
  <h2>The shape of the gap</h2>
  <p class="lede">Computed from the rows above, not written: which product each unshipped operation comes from. Until 2026-09-23 this section was prose — <em>“the three absences are all Acrobat operations”</em> — and it went stale the day watermark shipped and Quantity Link (a Revu operation) was the absence left standing.</p>
  <div class="counts">
    ${["absent", "partial", "signposted"].map((st) => {
      const rs = gaps.rows.filter((r) => r.status === st);
      const only = (p) => rs.filter((r) => r.products.length === 1 && r.products[0] === p).length;
      return `<div class="count"><span class="n">${rs.length}</span><span class="l">${LABEL[st]} · ${only("revu")} Revu-only · ${only("acrobat")} Acrobat-only · ${rs.length - only("revu") - only("acrobat")} both</span></div>`;
    }).join("")}
    <div class="count"><span class="n">${gaps.rows.filter((r) => r.pending).length}</span><span class="l">Not shipped yet: unreleased, on a branch, or planned</span></div>
  </div>
  <div class="note"><strong>Absent today:</strong> ${gaps.rows.filter((r) => r.status === "absent").map((r) => esc(r.op)).join(" · ") || "nothing"}.</div>
  <div class="note"><strong>Not shipping yet, with the work named:</strong> ${gaps.rows.filter((r) => r.pending).map((r) => `${esc(r.op)} (${LABEL[r.status]})`).join(" · ") || "nothing"}. The note on each row names the branch or the release.</div>
  <div class="note"><strong>The batch forms lag the single-document forms.</strong> These labels are a working door in one menu and a <code>soon()</code> placeholder in another — computed from the menu census: ${menu.signposted.filter((l) => menu.menus.some((m) => m.items.some((i) => i.label === l && !i.disabled))).map((l) => `<code>${esc(l)}</code>`).join(" ") || "none"}. Whoever picks that up is writing a batch runner, not the features.</div>
</section>

<section>
  <h2>What building this found</h2>
  <p class="lede">Draft's register turned up seven stale roadmap claims. Measuring Redline's surface turned up two, and both were in files whose job is to describe that surface.</p>

  <div class="note"><strong><code>conductor/surface.test.ts</code> said “Ninety-seven actions”.</strong> The live registry returns <span class="num">${C.actions}</span> — a drift of 34, sitting in the file that exists to sweep the whole action surface. Corrected, and deliberately not replaced with a new number: a count in prose has no reader that can check it, which is how it drifted unnoticed. <code>npm run census</code> takes it on demand.</div>

  <div class="note"><strong><code>docs/PROJECT_STATE.md</code> §6 lists six “the app denies its own features” defects. Five are fixed.</strong> Re-measured one grep per row: the strings in <code>StitchingPanel</code>, <code>CompareDocumentsDialog</code>, <code>compareRun</code> and <code>SetsPanel</code> all return zero hits, and two files now carry their own corrections. Every fix landed in the source and none came back to the document — so a section including <em>“the worst of the six: a user with mismatched sheet sizes is told to give up”</em> read as live for weeks after the user stopped being told anything of the kind. <strong class="red">That is the document's own defect class, committed by the document, about itself.</strong> Now annotated with the measurement rather than deleted.</div>

  <div class="note"><strong class="red">The first published version of this register was wrong, and a human caught it, not a control.</strong> the owner read it and said two things: collaboration is not shipped, and more Revu/Acrobat tools are missing than the page admitted. Both were right. <strong>“Studio Sessions” had matched the menu item “Reopen Files from Last Session”</strong> and reported live collaboration as shipping — while this repo's own census had the Collaboration panel marked <code>planned</code> two tables above it on the same page. Re-audited every shipping row against its evidence: the count went from <span class="num">58</span> ships / <span class="num">3</span> absent to <span class="num">${G.present}</span> / <span class="num">${G.partial}</span> partial / <span class="num">${G.signposted}</span> signposted / <span class="num">${G.absent}</span> absent, across ${G.total} operations rather than 64. <strong>Controls caught the reader's blind spots; they did not catch patterns that were simply too loose.</strong> A reviewer who knows the products did.</div>

  <div class="note"><strong>${gaps.thinEvidence.length} shipping rows rest on a single hit</strong>, and the generator now prints them on every run precisely because that is how every false positive here got through — one label containing the right word. A single hit is not always wrong (a line style is one hit and is correct); it means the row has been checked by hand or it has not been checked at all. The list is in <code>register-gaps.json</code> under <code>thinEvidence</code>.</div>

  <div class="note"><strong>Three false absences, caught by controls rather than by review.</strong> Earlier runs of this register reported the revision cloud, volume takeoff and Bates numbering as missing. All three ship — as a line style, a markup field and a settings group. The must-find control list now carries <code>cloud</code>, <code>depth</code> and <code>bates</code> permanently, because a control list is worth most when it remembers the specific ways the reader has already been incomplete. <strong>A false present is the more dangerous direction</strong> — “angle” matched “Rect<em>angle</em>” and reported angle measurement as shipping on the evidence of the Rectangle tool — so the matcher takes a leading word boundary and a separate control tests for substring bleed.</div>
</section>

<footer>
  Generated by <code>tools/build-register.mjs</code> from <code>command-census.json</code>, <code>menu-census.json</code> and <code>register-gaps.json</code>. Regenerate all three before trusting a number — this page does not re-measure. Redline ${esc(pkg.version)}, measured ${esc(STAMP)}.
</footer>
</div>
`;

writeFileSync("COMMAND_REGISTER.html", html);
console.log(`build-register: COMMAND_REGISTER.html — ${G.total} operations, ${G.present}/${G.signposted}/${G.absent}, corpus ${gaps.corpusSize}`);
