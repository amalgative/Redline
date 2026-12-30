/**
 * Hash-chained organization audit-log export (`Track F4`).
 *
 * Normalizes Plan Room, Huddle, and Cloud organization audit records into a
 * canonical JSON SHA-256 hash-chained bundle (`amalgative.audit-log.v1`) with
 * JSON, formula-safe CSV, and wrapped PDF summary exports.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsiSafe } from "../export/winAnsi";

export const AUDIT_BUNDLE_SCHEMA = "amalgative.audit-log.v1" as const;

export interface OrgAuditRecord {
  ts: number;
  source: "planroom" | "huddle" | "cloud" | "workspace";
  actor: string;
  action: string;
  detail: string;
  entryHash?: string;
}

export interface SignedAuditBundle {
  schema: typeof AUDIT_BUNDLE_SCHEMA;
  orgName: string;
  exportedAt: number;
  entryCount: number;
  chainRootSha256: string;
  entries: OrgAuditRecord[];
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function csvCell(val: string): string {
  let s = String(val ?? "");
  // Neutralize spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function canonicalAuditPayload(prevHash: string, r: Omit<OrgAuditRecord, "entryHash">): string {
  return JSON.stringify([prevHash, r.ts, r.source, r.actor, r.action, r.detail]);
}

function wrapTextLines(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w.length > maxChars ? w.slice(0, maxChars) : w;
      let rem = w.length > maxChars ? w.slice(maxChars) : "";
      while (rem.length > 0) {
        lines.push(cur);
        cur = rem.slice(0, maxChars);
        rem = rem.slice(maxChars);
      }
      continue;
    }
    if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export async function buildSignedAuditBundle(
  orgName: string,
  rawEntries: readonly Omit<OrgAuditRecord, "entryHash">[],
  exportedAt = Date.now(),
): Promise<SignedAuditBundle> {
  const sorted = [...rawEntries].sort((a, b) => a.ts - b.ts);
  let prevHash = "0".repeat(64);
  const entries: OrgAuditRecord[] = [];
  for (const r of sorted) {
    const payload = canonicalAuditPayload(prevHash, r);
    const entryHash = await sha256Hex(payload);
    entries.push({ ...r, entryHash });
    prevHash = entryHash;
  }
  return {
    schema: AUDIT_BUNDLE_SCHEMA,
    orgName: orgName.trim() || "Amalgative Workspace",
    exportedAt,
    entryCount: entries.length,
    chainRootSha256: prevHash,
    entries,
  };
}

export async function verifyAuditBundleHashChain(bundle: SignedAuditBundle): Promise<boolean> {
  if (bundle.schema !== AUDIT_BUNDLE_SCHEMA) return false;
  if (bundle.entryCount !== bundle.entries.length) return false;
  let prevHash = "0".repeat(64);
  for (const r of bundle.entries) {
    const payload = canonicalAuditPayload(prevHash, r);
    const expected = await sha256Hex(payload);
    if (r.entryHash !== expected) return false;
    prevHash = expected;
  }
  return bundle.chainRootSha256 === prevHash;
}

export function exportSignedAuditJson(bundle: SignedAuditBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export function exportSignedAuditCsv(bundle: SignedAuditBundle): string {
  const header = ["timestamp_iso", "source", "actor", "action", "detail", "entry_sha256"].join(",");
  const rows = bundle.entries.map((e) =>
    [
      csvCell(new Date(e.ts).toISOString()),
      csvCell(e.source),
      csvCell(e.actor),
      csvCell(e.action),
      csvCell(e.detail),
      csvCell(e.entryHash ?? ""),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

export async function buildSignedAuditReportPdf(bundle: SignedAuditBundle): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageW = 612;
  const pageH = 792;
  const margin = 42;
  let page = doc.addPage([pageW, pageH]);
  let y = pageH - margin;

  page.drawText(winAnsiSafe("Amalgative Organization Audit Log (Hash-Chained)"), {
    x: margin,
    y,
    size: 16,
    font: bold,
    color: rgb(0.1, 0.1, 0.12),
  });
  y -= 20;
  page.drawText(winAnsiSafe(`Organization: ${bundle.orgName}`), { x: margin, y, size: 10, font });
  y -= 14;
  page.drawText(
    winAnsiSafe(`Exported: ${new Date(bundle.exportedAt).toISOString()}  |  Entries: ${bundle.entryCount}`),
    { x: margin, y, size: 9, font, color: rgb(0.3, 0.3, 0.35) },
  );
  y -= 14;
  page.drawText(winAnsiSafe(`SHA-256 Chain Root (unkeyed): ${bundle.chainRootSha256}`), {
    x: margin,
    y,
    size: 8,
    font,
    color: rgb(0.12, 0.35, 0.2),
  });
  y -= 22;

  for (const e of bundle.entries) {
    const headLines = wrapTextLines(
      `${new Date(e.ts).toISOString()}  [${e.source.toUpperCase()}]  ${e.actor}  —  ${e.action}`,
      100,
    );
    const detailLines = wrapTextLines(
      `${e.detail || "—"}   (sha256: ${(e.entryHash ?? "").slice(0, 16)}…)`,
      112,
    );
    const needed = headLines.length * 11 + detailLines.length * 10 + 6;
    if (y < margin + needed) {
      page = doc.addPage([pageW, pageH]);
      y = pageH - margin;
    }
    for (const ln of headLines) {
      page.drawText(winAnsiSafe(ln), { x: margin, y, size: 8.5, font: bold, color: rgb(0.1, 0.1, 0.12) });
      y -= 11;
    }
    for (const ln of detailLines) {
      page.drawText(winAnsiSafe(ln), { x: margin + 8, y, size: 7.5, font, color: rgb(0.35, 0.35, 0.4) });
      y -= 10;
    }
    y -= 4;
  }

  return doc.save();
}
