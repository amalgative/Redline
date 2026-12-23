/**
 * Pure-TS contract parsers & adapters for Amalgative `.amspec` (`SpecDocument`)
 * and `SpecManifest` payloads shared with Amalgative Draft and Amalgative Record.
 *
 * Zero external dependencies. Mirrors `AMSPEC_FORMAT` / `AMSPEC_MANIFEST_FORMAT` v1.
 */

import type { SpecSectionTarget } from "../links/calloutAudit";

export const AMSPEC_FORMAT = "amalgative-spec" as const;
export const AMSPEC_MANIFEST_FORMAT = "amalgative-spec-manifest" as const;
export const AMSPEC_SCHEMA_VERSION = 1 as const;

export const SPEC_CLASSIFICATIONS = [
  "csi-masterformat",
  "uniformat",
  "caws",
  "outline",
] as const;
export type SpecClassification = (typeof SPEC_CLASSIFICATIONS)[number];

export const SPEC_ITEM_STATUSES = ["active", "excluded", "superseded"] as const;
export type SpecItemStatus = (typeof SPEC_ITEM_STATUSES)[number];

export const SPEC_AUTHORING_MODES = ["outline", "threePart"] as const;
export type SpecAuthoringMode = (typeof SPEC_AUTHORING_MODES)[number];

export interface SpecItemMetadata {
  manufacturer?: string;
  product?: string;
  fireRating?: string;
  finish?: string;
  unitBasis?: string;
  submittals?: string[];
}

export interface SpecItem {
  id: string;
  code: string;
  division: string;
  title: string;
  keynote: string;
  status: SpecItemStatus;
  mode: SpecAuthoringMode;
  metadata: SpecItemMetadata;
  outlineNotes?: string;
  parts?: { general: string; products: string; execution: string };
}

export interface SpecDocument {
  format: typeof AMSPEC_FORMAT;
  schemaVersion: typeof AMSPEC_SCHEMA_VERSION;
  classification: SpecClassification;
  project: { name: string; number: string; issueLabel?: string };
  items: SpecItem[];
}

export interface SpecManifestAssigned {
  specItemId: string;
  code: string;
  title: string;
  typeIds: string[];
  materials: string[];
  elementCount: number;
}

export interface SpecManifestUnassignedType {
  typeId: string;
  name: string;
  category: string;
  elementCount: number;
}

export interface SpecManifestUnassignedMaterial {
  material: string;
  typeIds: string[];
}

export interface SpecManifestOrphanedRef {
  specItemId: string;
  targetKind: "type" | "layer";
  typeId: string;
  label: string;
}

export interface SpecManifest {
  format: typeof AMSPEC_MANIFEST_FORMAT;
  schemaVersion: typeof AMSPEC_SCHEMA_VERSION;
  project: { name: string; number: string };
  assigned: SpecManifestAssigned[];
  unassignedTypes: SpecManifestUnassignedType[];
  unassignedMaterials: SpecManifestUnassignedMaterial[];
  orphanedRefs: SpecManifestOrphanedRef[];
  unusedSpecIds: string[];
}

export interface SubmittalRequirement {
  specItemId: string;
  code: string;
  title: string;
  requirement: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** Validate and parse an `.amspec` JSON value (`SpecDocument` v1). */
export function parseSpecDocument(raw: unknown): SpecDocument | null {
  if (!isRecord(raw)) return null;
  if (raw.format !== AMSPEC_FORMAT || raw.schemaVersion !== AMSPEC_SCHEMA_VERSION) return null;
  if (!SPEC_CLASSIFICATIONS.includes(raw.classification as SpecClassification)) return null;
  if (!isRecord(raw.project) || typeof raw.project.name !== "string" || typeof raw.project.number !== "string") {
    return null;
  }
  if (!Array.isArray(raw.items)) return null;
  const items: SpecItem[] = [];
  for (const it of raw.items) {
    if (!isRecord(it)) return null;
    if (
      typeof it.id !== "string" || !it.id.trim() ||
      typeof it.code !== "string" || !it.code.trim() ||
      typeof it.division !== "string" || !it.division.trim() ||
      typeof it.title !== "string" || !it.title.trim() ||
      typeof it.keynote !== "string"
    ) {
      return null;
    }
    if (!SPEC_ITEM_STATUSES.includes(it.status as SpecItemStatus)) return null;
    if (!SPEC_AUTHORING_MODES.includes(it.mode as SpecAuthoringMode)) return null;
    const rawMeta = isRecord(it.metadata) ? it.metadata : {};
    const metadata: SpecItemMetadata = {
      ...(typeof rawMeta.manufacturer === "string" ? { manufacturer: rawMeta.manufacturer } : {}),
      ...(typeof rawMeta.product === "string" ? { product: rawMeta.product } : {}),
      ...(typeof rawMeta.fireRating === "string" ? { fireRating: rawMeta.fireRating } : {}),
      ...(typeof rawMeta.finish === "string" ? { finish: rawMeta.finish } : {}),
      ...(typeof rawMeta.unitBasis === "string" ? { unitBasis: rawMeta.unitBasis } : {}),
      ...(isStringArray(rawMeta.submittals) ? { submittals: rawMeta.submittals } : {}),
    };
    const parts =
      isRecord(it.parts) &&
      typeof it.parts.general === "string" &&
      typeof it.parts.products === "string" &&
      typeof it.parts.execution === "string"
        ? { general: it.parts.general, products: it.parts.products, execution: it.parts.execution }
        : undefined;
    items.push({
      id: it.id,
      code: it.code,
      division: it.division,
      title: it.title,
      keynote: it.keynote,
      status: it.status as SpecItemStatus,
      mode: it.mode as SpecAuthoringMode,
      metadata,
      ...(typeof it.outlineNotes === "string" ? { outlineNotes: it.outlineNotes } : {}),
      ...(parts ? { parts } : {}),
    });
  }
  return {
    format: AMSPEC_FORMAT,
    schemaVersion: AMSPEC_SCHEMA_VERSION,
    classification: raw.classification as SpecClassification,
    project: {
      name: raw.project.name,
      number: raw.project.number,
      ...(typeof raw.project.issueLabel === "string" ? { issueLabel: raw.project.issueLabel } : {}),
    },
    items,
  };
}

/** Validate and parse a `SpecManifest` JSON value (v1). */
export function parseSpecManifest(raw: unknown): SpecManifest | null {
  if (!isRecord(raw)) return null;
  if (raw.format !== AMSPEC_MANIFEST_FORMAT || raw.schemaVersion !== AMSPEC_SCHEMA_VERSION) return null;
  if (!isRecord(raw.project) || typeof raw.project.name !== "string" || typeof raw.project.number !== "string") {
    return null;
  }
  if (
    !Array.isArray(raw.assigned) ||
    !Array.isArray(raw.unassignedTypes) ||
    !Array.isArray(raw.unassignedMaterials) ||
    !Array.isArray(raw.orphanedRefs) ||
    !isStringArray(raw.unusedSpecIds)
  ) {
    return null;
  }
  const assigned: SpecManifestAssigned[] = [];
  for (const a of raw.assigned) {
    if (
      !isRecord(a) ||
      typeof a.specItemId !== "string" ||
      typeof a.code !== "string" ||
      typeof a.title !== "string" ||
      !isStringArray(a.typeIds) ||
      !isStringArray(a.materials) ||
      !isNonNegInt(a.elementCount)
    ) {
      return null;
    }
    assigned.push({
      specItemId: a.specItemId,
      code: a.code,
      title: a.title,
      typeIds: a.typeIds,
      materials: a.materials,
      elementCount: a.elementCount,
    });
  }
  const unassignedTypes: SpecManifestUnassignedType[] = [];
  for (const u of raw.unassignedTypes) {
    if (
      !isRecord(u) ||
      typeof u.typeId !== "string" ||
      typeof u.name !== "string" ||
      typeof u.category !== "string" ||
      !isNonNegInt(u.elementCount)
    ) {
      return null;
    }
    unassignedTypes.push({ typeId: u.typeId, name: u.name, category: u.category, elementCount: u.elementCount });
  }
  const unassignedMaterials: SpecManifestUnassignedMaterial[] = [];
  for (const u of raw.unassignedMaterials) {
    if (!isRecord(u) || typeof u.material !== "string" || !isStringArray(u.typeIds)) return null;
    unassignedMaterials.push({ material: u.material, typeIds: u.typeIds });
  }
  const orphanedRefs: SpecManifestOrphanedRef[] = [];
  for (const o of raw.orphanedRefs) {
    if (
      !isRecord(o) ||
      typeof o.specItemId !== "string" ||
      (o.targetKind !== "type" && o.targetKind !== "layer") ||
      typeof o.typeId !== "string" ||
      typeof o.label !== "string"
    ) {
      return null;
    }
    orphanedRefs.push({
      specItemId: o.specItemId,
      targetKind: o.targetKind,
      typeId: o.typeId,
      label: o.label,
    });
  }
  return {
    format: AMSPEC_MANIFEST_FORMAT,
    schemaVersion: AMSPEC_SCHEMA_VERSION,
    project: { name: raw.project.name, number: raw.project.number },
    assigned,
    unassignedTypes,
    unassignedMaterials,
    orphanedRefs,
    unusedSpecIds: raw.unusedSpecIds,
  };
}

/** Extract trimmed submittal requirements from active `.amspec` items (mirrors Amalgative Record). */
export function extractSubmittalRequirements(doc: SpecDocument): SubmittalRequirement[] {
  const out: SubmittalRequirement[] = [];
  for (const item of doc.items) {
    if (item.status !== "active") continue;
    for (const s of item.metadata.submittals ?? []) {
      const req = s.trim();
      if (!req) continue;
      out.push({ specItemId: item.id, code: item.code, title: item.title, requirement: req });
    }
  }
  return out;
}

export interface SubmittalChecklistResult extends SubmittalRequirement {
  matched: boolean;
}

/** Match active `.amspec` submittal requirements against attached submittal text. */
export function matchSubmittalRequirements(
  doc: SpecDocument,
  submittalText: string,
): SubmittalChecklistResult[] {
  const haystack = submittalText.toLowerCase();
  return extractSubmittalRequirements(doc).map((req) => ({
    ...req,
    matched: haystack.length > 0 && haystack.includes(req.requirement.toLowerCase()),
  }));
}

/** Flatten active `.amspec` items into structured text for deterministic/AI cross-checking. */
export function formatSpecDocumentAsText(doc: SpecDocument): string {
  const lines: string[] = [];
  if (doc.project.name || doc.project.number) {
    lines.push(`PROJECT: ${[doc.project.number, doc.project.name].filter(Boolean).join(" — ")}${doc.project.issueLabel ? ` (${doc.project.issueLabel})` : ""}`);
  }
  for (const item of doc.items) {
    if (item.status !== "active") continue;
    lines.push(`SECTION ${item.code} ${item.title}`);
    if (item.keynote.trim()) lines.push(`Keynote: ${item.keynote.trim()}`);
    const m = item.metadata;
    if (m.manufacturer) lines.push(`Manufacturer: ${m.manufacturer}`);
    if (m.product) lines.push(`Product: ${m.product}`);
    if (m.fireRating) lines.push(`Fire Rating: ${m.fireRating}`);
    if (m.finish) lines.push(`Finish: ${m.finish}`);
    if (m.unitBasis) lines.push(`Unit Basis: ${m.unitBasis}`);
    if (m.submittals?.length) {
      lines.push(`Submittals: ${m.submittals.filter((s) => s.trim()).join("; ")}`);
    }
    if (item.outlineNotes?.trim()) lines.push(item.outlineNotes.trim());
    if (item.parts) {
      if (item.parts.general.trim()) lines.push(`Part 1 - General: ${item.parts.general.trim()}`);
      if (item.parts.products.trim()) lines.push(`Part 2 - Products: ${item.parts.products.trim()}`);
      if (item.parts.execution.trim()) lines.push(`Part 3 - Execution: ${item.parts.execution.trim()}`);
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

/** Flatten a `SpecManifest` into readable summary text for AI/spec cross-check. */
export function formatSpecManifestAsText(manifest: SpecManifest): string {
  const lines: string[] = [
    `SPEC MANIFEST: ${[manifest.project.number, manifest.project.name].filter(Boolean).join(" — ") || "Project"}`,
    `Assigned sections: ${manifest.assigned.length}`,
  ];
  for (const a of manifest.assigned) {
    lines.push(`SECTION ${a.code} ${a.title} (${a.elementCount} elements, ${a.typeIds.length} types)`);
  }
  if (manifest.orphanedRefs.length > 0) {
    lines.push("", "Orphaned Spec References:");
    for (const o of manifest.orphanedRefs) {
      lines.push(`- [${o.targetKind}] ${o.label} -> missing specId ${o.specItemId}`);
    }
  }
  if (manifest.unassignedTypes.length > 0) {
    lines.push("", "Unassigned Types:");
    for (const u of manifest.unassignedTypes) {
      lines.push(`- ${u.category}: ${u.name} (${u.elementCount} elements)`);
    }
  }
  if (manifest.unassignedMaterials.length > 0) {
    lines.push("", "Unassigned Materials:");
    for (const m of manifest.unassignedMaterials) {
      lines.push(`- ${m.material} (${m.typeIds.length} types)`);
    }
  }
  if (manifest.unusedSpecIds.length > 0) {
    lines.push("", `Unused Spec IDs: ${manifest.unusedSpecIds.join(", ")}`);
  }
  return lines.join("\n");
}

/** Convert active `.amspec` items into `SpecSectionTarget[]` for `LinksPanel` callout auditing. */
export function specDocumentToCalloutTargets(doc: SpecDocument, filePath?: string): SpecSectionTarget[] {
  const out: SpecSectionTarget[] = [];
  const seen = new Set<string>();
  doc.items.forEach((item, idx) => {
    if (item.status !== "active") return;
    const compact = item.code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!compact || seen.has(compact)) return;
    seen.add(compact);
    out.push({
      code: item.code.trim(),
      compact,
      title: item.title.trim(),
      page: idx,
      ...(filePath ? { docPath: filePath } : {}),
    });
  });
  return out;
}
