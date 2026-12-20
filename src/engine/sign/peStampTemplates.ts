/**
 * Reusable Professional Engineer (PE) / Architect Stamp Signature Templates (`Track G2`).
 * Generates crisp circular or rectangular SVG seal graphics suitable for embedding
 * inside `SignDocumentDialog` visual signature appearances.
 */

export type PeSealStyle = "circular" | "rectangular";

export interface PeStampTemplate {
  id: string;
  name: string;
  state: string;
  discipline: string;
  licenseNumber: string;
  registrantName: string;
  expirationDate?: string;
  sealStyle: PeSealStyle;
  borderColor: string;
  includeDateLine: boolean;
}

const STORAGE_KEY = "amed.peStampTemplates.v1";

function escXml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function loadPeStampTemplates(): PeStampTemplate[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PeStampTemplate[]) : [];
  } catch {
    return [];
  }
}

export function savePeStampTemplates(templates: readonly PeStampTemplate[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Ignore quota errors.
  }
}

export function renderPeStampSvg(tpl: PeStampTemplate): string {
  const color = /^#[0-9a-fA-F]{6}$/.test(tpl.borderColor) ? tpl.borderColor : "#1e3a8a";
  const state = escXml(tpl.state.toUpperCase() || "STATE");
  const discipline = escXml(tpl.discipline.toUpperCase() || "PROFESSIONAL ENGINEER");
  const lic = escXml(tpl.licenseNumber || "NO. 00000");
  const name = escXml(tpl.registrantName.toUpperCase() || "REGISTRANT NAME");
  const exp = tpl.expirationDate ? escXml(`EXP. ${tpl.expirationDate}`) : "";
  const dateLine = tpl.includeDateLine ? "SIGNED: ____________" : "";

  if (tpl.sealStyle === "rectangular") {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160">`,
      `<rect x="4" y="4" width="312" height="152" rx="4" fill="#ffffff" stroke="${color}" stroke-width="4"/>`,
      `<rect x="12" y="12" width="296" height="136" rx="2" fill="none" stroke="${color}" stroke-width="1.5"/>`,
      `<text x="160" y="38" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="13" font-weight="bold" fill="${color}">${state}</text>`,
      `<text x="160" y="60" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="12" font-weight="bold" fill="${color}">${discipline}</text>`,
      `<line x1="36" y1="70" x2="284" y2="70" stroke="${color}" stroke-width="1"/>`,
      `<text x="160" y="92" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="14" font-weight="bold" fill="${color}">${lic}</text>`,
      `<text x="160" y="114" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="12" fill="${color}">${name}</text>`,
      dateLine || exp
        ? `<text x="160" y="136" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="10" fill="${color}">${escXml([dateLine, exp].filter(Boolean).join("  ·  "))}</text>`
        : "",
      `</svg>`,
    ].join("");
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">`,
    `<circle cx="120" cy="120" r="112" fill="#ffffff" stroke="${color}" stroke-width="4"/>`,
    `<circle cx="120" cy="120" r="102" fill="none" stroke="${color}" stroke-width="1.5"/>`,
    `<circle cx="120" cy="120" r="72" fill="none" stroke="${color}" stroke-width="1.5"/>`,
    `<text x="120" y="42" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="12" font-weight="bold" fill="${color}">${state}</text>`,
    `<text x="120" y="95" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="10" font-weight="bold" fill="${color}">${discipline}</text>`,
    `<text x="120" y="120" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="14" font-weight="bold" fill="${color}">${lic}</text>`,
    `<text x="120" y="142" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="10" font-weight="bold" fill="${color}">${name}</text>`,
    exp ? `<text x="120" y="162" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${color}">${exp}</text>` : "",
    dateLine ? `<text x="120" y="204" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${color}">${dateLine}</text>` : "",
    `</svg>`,
  ].join("");
}

export function peStampSvgDataUrl(tpl: PeStampTemplate): string {
  const svg = renderPeStampSvg(tpl);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
