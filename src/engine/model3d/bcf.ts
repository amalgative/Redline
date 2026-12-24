import { buildZip, readZip } from "../export/zipArchive";
import { sectionBoxPlanes, type Model3DPin, type Model3DPinComment, type SavedViewpoint, type SectionState } from "./section";
import type { Box3 } from "./camera";

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: false });

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function tagText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(xml);
  return m ? decodeXml(m[1]!.trim()) : undefined;
}

function parseBcfComments(markupXml: string): Model3DPinComment[] {
  const comments: Model3DPinComment[] = [];
  const blockRe = /<Comment\b([^>]*)>([\s\S]*?)<\/Comment>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(markupXml)) !== null) {
    const attrs = m[1] ?? "";
    let body = m[2] ?? "";
    // BCF nests <Comment>text</Comment> inside <Comment Guid="...">...</Comment>.
    // When the outer regex stopped at the inner </Comment>, extend to the next closing tag.
    if (/<Comment(?:\s[^>]*)?>/i.test(body)) {
      const closeAfter = markupXml.indexOf("</Comment>", blockRe.lastIndex);
      if (closeAfter !== -1) {
        body = markupXml.slice(m.index + m[0].indexOf(">") + 1, closeAfter);
        blockRe.lastIndex = closeAfter + "</Comment>".length;
      }
    }
    const id = /Guid="([^"]+)"/i.exec(attrs)?.[1] ?? `bcf-cmt-${comments.length + 1}`;
    const author = tagText(body, "Author") ?? "Reviewer";
    const date = tagText(body, "Date") ?? "";
    const innerText = tagText(body, "Comment") ?? decodeXml(body.replace(/<[^>]+>/g, "").trim());
    if (!innerText) continue;
    comments.push({ id, author, date, text: innerText });
  }
  return comments;
}

function makeGuid(seed: string, idx: number): string {
  const clean = seed.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().padEnd(12, "0").slice(0, 12);
  const hexIdx = (idx + 1).toString(16).padStart(8, "0");
  return `${hexIdx}-bcf2-41a0-9000-${clean}`;
}

function decodePngDataUrl(src: string | undefined): Uint8Array | null {
  if (!src) return null;
  const m = /^data:image\/png;base64,(.+)$/i.exec(src.trim());
  if (!m) return null;
  const b64 = m[1]!;
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Export Redline 3D Issue Pins into a BCF 2.1 or 3.0 `.bcfzip` archive readable by Revit/Solibri/Navisworks/Draft. */
export function exportPinsToBcfZip(
  pins: readonly Model3DPin[],
  opts: { modelName?: string; viewpoints?: readonly SavedViewpoint[]; section?: SectionState; modelBox?: Box3; version?: "2.1" | "3.0" } = {},
): Uint8Array {
  const bcfVer = opts.version === "3.0" ? "3.0" : "2.1";
  const entries: { name: string; data: Uint8Array }[] = [
    {
      name: "bcf.version",
      data: utf8Enc.encode(
        `<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="${bcfVer}" xsi:noNamespaceSchemaLocation="version.xsd" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n  <DetailedVersion>${bcfVer}</DetailedVersion>\n</Version>\n`,
      ),
    },
  ];

  const vpsById = new Map((opts.viewpoints ?? []).map((v) => [v.id, v]));
  const defaultVp = opts.viewpoints?.[0];
  pins.forEach((pin, idx) => {
    const guid = makeGuid(pin.id, idx);
    const vpGuid = makeGuid(`vp-${pin.id}`, idx);
    const vpForPin = (pin.viewpointId ? vpsById.get(pin.viewpointId) : undefined) ?? defaultVp;
    const snapBytes = decodePngDataUrl(pin.snapshotDataUrl);
    const createdIso = new Date(pin.createdAt || Date.now()).toISOString();
    const bcfStatus = pin.status === "resolved" ? "Closed" : "Open";
    const descParts = [
      pin.notes,
      pin.elementName ? `Element: ${pin.elementName}` : "",
      opts.modelName ? `Model: ${opts.modelName}` : "",
    ].filter(Boolean);

    const commentItems: Model3DPinComment[] =
      pin.comments && pin.comments.length > 0
        ? pin.comments
        : pin.notes
          ? [
              {
                id: makeGuid(`cmt-${pin.id}`, idx),
                author: pin.author || "Redline",
                date: createdIso,
                text: pin.notes,
              },
            ]
          : [];
    const commentXml = commentItems
      .map((cmt, cIdx) => {
        const cGuid = cmt.id.includes("-") && cmt.id.length >= 16 ? cmt.id : makeGuid(`cmt-${pin.id}-${cIdx}`, idx);
        return [
          `  <Comment Guid="${escapeXml(cGuid)}">`,
          `    <Date>${escapeXml(cmt.date || createdIso)}</Date>`,
          `    <Author>${escapeXml(cmt.author || pin.author || "Redline")}</Author>`,
          `    <Comment>${escapeXml(cmt.text)}</Comment>`,
          `    <Viewpoint Guid="${escapeXml(vpGuid)}" />`,
          "  </Comment>",
        ].join("\n");
      })
      .join("\n");

    const markupXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Markup xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
      `  <Topic Guid="${escapeXml(guid)}" TopicType="Issue" TopicStatus="${bcfStatus}">`,
      `    <ReferenceLink>${escapeXml(pin.id)}</ReferenceLink>`,
      `    <Title>${escapeXml(pin.title)}</Title>`,
      `    <CreationDate>${escapeXml(createdIso)}</CreationDate>`,
      `    <CreationAuthor>${escapeXml(pin.author || "Redline")}</CreationAuthor>`,
      `    <Description>${escapeXml(descParts.join(" | "))}</Description>`,
      ...(bcfVer === "3.0"
        ? [
            `    <Priority>${escapeXml(pin.priority || "Normal")}</Priority>`,
            `    <AssignedTo>${escapeXml(pin.assignedTo || pin.author || "Unassigned")}</AssignedTo>`,
          ]
        : []),
      "  </Topic>",
      ...(commentXml ? [commentXml] : []),
      `  <Viewpoints Guid="${escapeXml(vpGuid)}">`,
      "    <Viewpoint>viewpoint.bcfv</Viewpoint>",
      ...(snapBytes ? ["    <Snapshot>snapshot.png</Snapshot>"] : []),
      "  </Viewpoints>",
      "</Markup>",
    ].join("\n");

    const camX = vpForPin ? vpForPin.target[0] + Math.sin(vpForPin.orbit.theta) * Math.sin(vpForPin.orbit.phi) * vpForPin.orbit.distance : pin.pos[0] + 4;
    const camY = vpForPin ? vpForPin.target[1] + Math.cos(vpForPin.orbit.phi) * vpForPin.orbit.distance : pin.pos[1] + 3;
    const camZ = vpForPin ? vpForPin.target[2] + Math.cos(vpForPin.orbit.theta) * Math.sin(vpForPin.orbit.phi) * vpForPin.orbit.distance : pin.pos[2] + 4;
    const dx = pin.pos[0] - camX;
    const dy = pin.pos[1] - camY;
    const dz = pin.pos[2] - camZ;
    const dLen = Math.hypot(dx, dy, dz) || 1;

    const activeSection = vpForPin?.section ?? opts.section;
    const clipPlanes =
      activeSection && opts.modelBox ? sectionBoxPlanes(opts.modelBox, activeSection) : [];
    const clippingXml = clipPlanes.length
      ? [
          "  <ClippingPlanes>",
          ...clipPlanes.map((pl) => {
            const px = -pl.normal[0] * pl.constant;
            const py = -pl.normal[1] * pl.constant;
            const pz = -pl.normal[2] * pl.constant;
            return [
              "    <ClippingPlane>",
              `      <Location><X>${px.toFixed(4)}</X><Y>${(-pz).toFixed(4)}</Y><Z>${py.toFixed(4)}</Z></Location>`,
              `      <Direction><X>${(-pl.normal[0]).toFixed(4)}</X><Y>${pl.normal[2].toFixed(4)}</Y><Z>${(-pl.normal[1]).toFixed(4)}</Z></Direction>`,
              "    </ClippingPlane>",
            ].join("\n");
          }),
          "  </ClippingPlanes>",
        ].join("\n")
      : "";

    const vpXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<VisualizationInfo Guid="${escapeXml(vpGuid)}">`,
      pin.elementId
        ? `  <Components><Selection><Component IfcGuid="${escapeXml(pin.elementId)}" /></Selection></Components>`
        : "  <Components />",
      "  <PerspectiveCamera>",
      // Convert Y-up Redline coords (x, y, z) back to BCF/IFC Z-up (x, -z, y)
      `    <CameraViewpoint><X>${pin.pos[0].toFixed(4)}</X><Y>${(-pin.pos[2]).toFixed(4)}</Y><Z>${pin.pos[1].toFixed(4)}</Z></CameraViewpoint>`,
      `    <CameraDirection><X>${(dx / dLen).toFixed(4)}</X><Y>${(-dz / dLen).toFixed(4)}</Y><Z>${(dy / dLen).toFixed(4)}</Z></CameraDirection>`,
      "    <CameraUpVector><X>0</X><Y>0</Y><Z>1</Z></CameraUpVector>",
      "    <FieldOfView>45</FieldOfView>",
      "  </PerspectiveCamera>",
      ...(clippingXml ? [clippingXml] : []),
      "</VisualizationInfo>",
    ].join("\n");

    entries.push({ name: `${guid}/markup.bcf`, data: utf8Enc.encode(markupXml) });
    entries.push({ name: `${guid}/viewpoint.bcfv`, data: utf8Enc.encode(vpXml) });
    if (snapBytes) entries.push({ name: `${guid}/snapshot.png`, data: snapBytes });
  });

  return buildZip(entries);
}

/** Import BCF 2.1 `.bcfzip` topics and viewpoints as Redline 3D Issue Pins. */
export async function importPinsFromBcfZip(bytes: Uint8Array): Promise<Model3DPin[]> {
  const files = await readZip(bytes);
  const byFolder = new Map<string, { markup?: string; viewpoint?: string }>();
  for (const [name, data] of files.entries()) {
    const clean = name.replace(/\\/g, "/");
    const slash = clean.indexOf("/");
    if (slash <= 0) continue;
    const folder = clean.slice(0, slash);
    const tail = clean.slice(slash + 1).toLowerCase();
    const rec = byFolder.get(folder) ?? {};
    if (tail === "markup.bcf") rec.markup = utf8Dec.decode(data);
    else if (tail.endsWith(".bcfv")) rec.viewpoint = utf8Dec.decode(data);
    byFolder.set(folder, rec);
  }

  const out: Model3DPin[] = [];
  for (const [folder, rec] of byFolder.entries()) {
    if (!rec.markup) continue;
    const topicMatch = /<Topic\b([^>]*)>/i.exec(rec.markup);
    const attrs = topicMatch?.[1] ?? "";
    const statusRaw = /TopicStatus="([^"]+)"/i.exec(attrs)?.[1] ?? "Open";
    const guid = /Guid="([^"]+)"/i.exec(attrs)?.[1] ?? folder;
    const title = tagText(rec.markup, "Title") || `BCF Issue ${out.length + 1}`;
    const comments = parseBcfComments(rec.markup);
    const desc = tagText(rec.markup, "Description") || comments[0]?.text;
    const author = tagText(rec.markup, "CreationAuthor");
    const priority = tagText(rec.markup, "Priority");
    const assignedTo = tagText(rec.markup, "AssignedTo");
    const refLink = tagText(rec.markup, "ReferenceLink");
    const createdStr = tagText(rec.markup, "CreationDate");
    const createdAt = createdStr && !Number.isNaN(Date.parse(createdStr)) ? Date.parse(createdStr) : Date.now();

    let pos: [number, number, number] = [0, 0, 0];
    let cameraDirection: [number, number, number] | undefined;
    let cameraFov: number | undefined;
    let elementId: string | undefined;
    if (rec.viewpoint) {
      const vpBlock = /<CameraViewpoint>([\s\S]*?)<\/CameraViewpoint>/i.exec(rec.viewpoint)?.[1] ?? "";
      const x = Number(tagText(vpBlock, "X") ?? "0") || 0;
      const yBcf = Number(tagText(vpBlock, "Y") ?? "0") || 0;
      const zBcf = Number(tagText(vpBlock, "Z") ?? "0") || 0;
      // BCF Z-up -> Three.js Y-up
      pos = [x, zBcf, -yBcf];
      const dirBlock = /<CameraDirection>([\s\S]*?)<\/CameraDirection>/i.exec(rec.viewpoint)?.[1];
      if (dirBlock) {
        const dx = Number(tagText(dirBlock, "X") ?? "0");
        const dyBcf = Number(tagText(dirBlock, "Y") ?? "0");
        const dzBcf = Number(tagText(dirBlock, "Z") ?? "0");
        if (Number.isFinite(dx) && Number.isFinite(dyBcf) && Number.isFinite(dzBcf) && Math.hypot(dx, dyBcf, dzBcf) > 1e-6) {
          cameraDirection = [dx, dzBcf, -dyBcf];
        }
      }
      const fovRaw = Number(tagText(rec.viewpoint, "FieldOfView"));
      if (Number.isFinite(fovRaw) && fovRaw > 0 && fovRaw < 180) {
        cameraFov = fovRaw;
      }
      const compId = /IfcGuid="([^"]+)"/i.exec(rec.viewpoint)?.[1];
      if (compId) elementId = compId;
    }

    out.push({
      id: refLink || guid,
      title,
      ...(desc ? { notes: desc } : {}),
      status: /closed|resolved/i.test(statusRaw) ? "resolved" : "open",
      pos,
      ...(cameraDirection ? { cameraDirection } : {}),
      ...(cameraFov !== undefined ? { cameraFov } : {}),
      ...(elementId ? { elementId } : {}),
      ...(author ? { author } : {}),
      ...(priority ? { priority } : {}),
      ...(assignedTo ? { assignedTo } : {}),
      ...(comments.length > 0 ? { comments } : {}),
      createdAt,
    });
  }
  return out;
}

/**
 * Derive Redline spherical orbit angles (`theta`, `phi`) from a Three.js Y-up
 * BCF 3.0 camera look direction (`camera -> target`). Inverse of the spherical
 * camera position math in `exportPinsToBcfZip`.
 */
export function orbitFromCameraDirection(dir: [number, number, number]): { theta: number; phi: number } | null {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(len) || len <= 1e-6) return null;
  const phi = Math.acos(Math.max(-0.98, Math.min(0.98, -dir[1] / len)));
  const theta = Math.atan2(-dir[0], -dir[2]);
  return { theta, phi };
}
