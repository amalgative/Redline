import type { BimNode } from "./tree";

export type BimPropertyGroupId = "identity" | "pset" | "quantity" | "other";

export interface GroupedBimProperties {
  id: BimPropertyGroupId;
  label: string;
  entries: Array<{ key: string; label: string; value: string }>;
}

const IDENTITY_KEYS = new Set([
  "ifctype",
  "globalid",
  "name",
  "type",
  "objecttype",
  "tag",
  "fireratinghours",
  "uvalue",
  "rvalue",
  "speccode",
  "specitemid",
  "mepsystem",
  "mepshape",
  "mepsizemm",
  "mepelevationmm",
  "mepslopepct",
  "mepsleevefor",
  "portcount",
  "connectedports",
  "sectionprofile",
  "nominalsizemm",
  "familyid",
  "familyname",
  "familytype",
  "familytypeid",
  "familytypename",
  "discipline",
  "connectorcount",
  "connectors",
  "material",
  "description",
  "level",
  "storey",
  "buildingstorey",
  "longname",
  "predefinedtype",
]);

function classifyPropertyKey(key: string): { id: BimPropertyGroupId; label: string } {
  const lower = key.toLowerCase();
  const dot = key.indexOf(".");
  const prefix = dot > 0 ? key.slice(0, dot) : "";
  const shortLabel = dot > 0 ? key.slice(dot + 1) : key;
  const pLower = prefix.toLowerCase();

  if (IDENTITY_KEYS.has(lower) || IDENTITY_KEYS.has(shortLabel.toLowerCase())) {
    return { id: "identity", label: shortLabel };
  }
  if (pLower.startsWith("qto_") || pLower.includes("quantit") || pLower.includes("basequantit")) {
    return { id: "quantity", label: key };
  }
  if (pLower.startsWith("pset_") || pLower.includes("propertyset")) {
    return { id: "pset", label: key };
  }
  return { id: "other", label: key };
}

const GROUP_META: ReadonlyArray<{ id: BimPropertyGroupId; label: string }> = [
  { id: "identity", label: "Identity" },
  { id: "pset", label: "Property Sets" },
  { id: "quantity", label: "Quantities" },
  { id: "other", label: "Other" },
];

/**
 * Organizes a BIM node's flattened `<SetName>.<PropName>` properties into
 * Identity, Property Sets, Quantities, and Other groups, with optional
 * case-insensitive filtering across group label, key, and value.
 */
export function groupBimProperties(
  node: Pick<BimNode, "id" | "ifcType" | "properties">,
  filter?: string,
): GroupedBimProperties[] {
  const q = (filter ?? "").trim().toLowerCase();
  const buckets: Record<BimPropertyGroupId, Array<{ key: string; label: string; value: string }>> = {
    identity: [],
    pset: [],
    quantity: [],
    other: [],
  };

  if (node.ifcType) {
    buckets.identity.push({ key: "IfcType", label: "IfcType", value: node.ifcType });
  }
  const hasIdKey = Object.keys(node.properties).some((k) => k.toLowerCase() === "id");
  if (!hasIdKey && node.id) {
    buckets.identity.push({ key: "ElementId", label: "ElementId", value: node.id });
  }

  for (const [k, raw] of Object.entries(node.properties)) {
    const value = String(raw);
    const { id, label } = classifyPropertyKey(k);
    buckets[id].push({ key: k, label, value });
  }

  const out: GroupedBimProperties[] = [];
  for (const meta of GROUP_META) {
    const entries = buckets[meta.id].filter((e) => {
      if (!q) return true;
      return (
        meta.label.toLowerCase().includes(q) ||
        e.key.toLowerCase().includes(q) ||
        e.label.toLowerCase().includes(q) ||
        e.value.toLowerCase().includes(q)
      );
    });
    if (entries.length > 0) out.push({ id: meta.id, label: meta.label, entries });
  }
  return out;
}

/**
 * Produces a concise callout text block when linking or placing a 2D callout
 * straight from a selected 3D BIM/IFC element.
 */
export function summarizeBimCalloutText(node: Pick<BimNode, "label" | "ifcType" | "properties">): string {
  const parts: string[] = [node.label];
  if (node.ifcType) parts.push(node.ifcType);
  const mat = node.properties.Material ?? node.properties.material;
  if (mat !== undefined && String(mat).trim()) parts.push(String(mat).trim());
  const tag = node.properties.Tag ?? node.properties.tag;
  if (tag !== undefined && String(tag).trim()) parts.push(`Tag ${String(tag).trim()}`);
  return parts.join(" · ");
}
