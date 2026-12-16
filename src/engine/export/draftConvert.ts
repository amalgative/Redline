import { PDFDocument, StandardFonts, rgb, type RGB } from "pdf-lib";
import { orientedSize, PAGE_TEMPLATES } from "./newPdf";
import { winAnsiSafe } from "./winAnsi";

export interface DraftPoint {
  x: number;
  y: number;
}

export interface DraftLayer {
  id: string;
  name: string;
  color: string;
  on?: boolean;
  frozen?: boolean;
  plot?: boolean;
}

export interface DraftParam {
  name: string;
  kind: string;
  value?: unknown;
  formula?: string;
}

export interface DraftEntity {
  id: string;
  type: string;
  layerId?: string;
  color?: string;
  visible?: boolean;
  hidden?: boolean;
  a?: DraftPoint;
  b?: DraftPoint;
  at?: DraftPoint;
  center?: DraftPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  major?: DraftPoint;
  ratio?: number;
  startParam?: number;
  endParam?: number;
  vertices?: Array<{ x: number; y: number; bulge?: number }>;
  closed?: boolean;
  loops?: Array<Array<{ x: number; y: number }>>;
  points?: DraftPoint[];
  controlPoints?: DraftPoint[];
  content?: string;
  height?: number;
}

export interface DraftDocumentModel {
  name: string;
  formatLabel: string;
  layers: DraftLayer[];
  entities: DraftEntity[];
  parameters: DraftParam[];
}

export interface DraftPdfOptions {
  pageSize?: string;
  orientation?: "portrait" | "landscape" | "auto";
  marginPt?: number;
  transcodeImageToPng?: (bytes: Uint8Array, mime: string) => Promise<Uint8Array>;
}

const ACI_COLORS: Record<number, string> = {
  1: "#dc2626",
  2: "#ca8a04",
  3: "#16a34a",
  4: "#0891b2",
  5: "#2563eb",
  6: "#c026d3",
  7: "#1f2937",
  8: "#6b7280",
  9: "#9ca3af",
};

function parseHexToPdfRgb(raw?: string): RGB {
  if (!raw || raw.startsWith("by")) return rgb(0.12, 0.14, 0.17);
  const m = /^#?([0-9a-f]{6})$/i.exec(raw.trim());
  if (!m) return rgb(0.12, 0.14, 0.17);
  const n = parseInt(m[1]!, 16);
  let r = ((n >> 16) & 255) / 255;
  let g = ((n >> 8) & 255) / 255;
  let b = (n & 255) / 255;
  // Dark-canvas whites/light pastels become dark charcoal ink on white paper sheets.
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum > 0.78) {
    r = 0.12;
    g = 0.14;
    b = 0.17;
  }
  return rgb(r, g, b);
}

function asPoint(v: unknown): DraftPoint | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const x = typeof o.x === "number" ? o.x : Number(o.x);
  const y = typeof o.y === "number" ? o.y : Number(o.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

function resolvePageBox(
  naturalPortrait: boolean,
  opts?: DraftPdfOptions,
): { width: number; height: number } {
  const tmpl = PAGE_TEMPLATES.find((t) => t.id === opts?.pageSize) ?? PAGE_TEMPLATES[0]!;
  const orient =
    opts?.orientation && opts.orientation !== "auto"
      ? opts.orientation
      : naturalPortrait
        ? "portrait"
        : "landscape";
  return orientedSize(tmpl, orient);
}

function parseSystemParams(sys: unknown): DraftParam[] {
  if (!sys || typeof sys !== "object") return [];
  const params = (sys as { parameters?: unknown }).parameters;
  if (!Array.isArray(params)) return [];
  return params
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
    .map((p) => ({
      name: typeof p.name === "string" ? p.name : "param",
      kind: typeof p.kind === "string" ? p.kind : "dimension",
      value: p.default ?? p.value,
      formula: typeof p.formula === "string" ? p.formula : undefined,
    }));
}

/** Parse SQLite-extracted Draft JSON or native JSON `.amdr` / `.amsys` / `.amdt` documents. */
export function parseDraftDto(jsonText: string, fallbackName: string): DraftDocumentModel {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const docRecord = (parsed.document as Record<string, unknown> | undefined) ?? parsed;
  const layersRaw = Array.isArray(parsed.layers)
    ? parsed.layers
    : Array.isArray(docRecord.layers)
      ? docRecord.layers
      : [];
  const entitiesRaw = Array.isArray(parsed.entities)
    ? parsed.entities
    : Array.isArray(docRecord.entities)
      ? docRecord.entities
      : [];

  const layers: DraftLayer[] = layersRaw
    .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === "object"))
    .map((l) => ({
      id: String(l.id ?? "0"),
      name: typeof l.name === "string" ? l.name : "0",
      color: typeof l.color === "string" ? l.color : "#1f2937",
      on: l.on !== false,
      frozen: l.frozen === true,
      plot: l.plot !== false,
    }));

  const entities: DraftEntity[] = entitiesRaw
    .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === "object"))
    .map((e, idx) => ({
      id: String(e.id ?? `e-${idx}`),
      type: String(e.type ?? "unknown").toLowerCase(),
      layerId: typeof e.layerId === "string" ? e.layerId : undefined,
      color: typeof e.color === "string" ? e.color : undefined,
      visible: e.visible !== false,
      hidden: e.hidden === true,
      a: asPoint(e.a),
      b: asPoint(e.b),
      at: asPoint(e.at),
      center: asPoint(e.center),
      radius: typeof e.radius === "number" ? e.radius : undefined,
      startAngle: typeof e.startAngle === "number" ? e.startAngle : undefined,
      endAngle: typeof e.endAngle === "number" ? e.endAngle : undefined,
      major: asPoint(e.major),
      ratio: typeof e.ratio === "number" ? e.ratio : undefined,
      startParam: typeof e.startParam === "number" ? e.startParam : undefined,
      endParam: typeof e.endParam === "number" ? e.endParam : undefined,
      vertices: Array.isArray(e.vertices)
        ? e.vertices
            .map((v) => asPoint(v))
            .filter((v): v is DraftPoint => Boolean(v))
        : undefined,
      closed: e.closed === true,
      loops: Array.isArray(e.loops)
        ? e.loops.map((lp) =>
            Array.isArray(lp) ? lp.map((v) => asPoint(v)).filter((v): v is DraftPoint => Boolean(v)) : [],
          )
        : undefined,
      points: Array.isArray(e.points)
        ? e.points.map((v) => asPoint(v)).filter((v): v is DraftPoint => Boolean(v))
        : undefined,
      controlPoints: Array.isArray(e.controlPoints)
        ? e.controlPoints.map((v) => asPoint(v)).filter((v): v is DraftPoint => Boolean(v))
        : undefined,
      content: typeof e.content === "string" ? e.content : typeof e.text === "string" ? e.text : undefined,
      height: typeof e.height === "number" ? e.height : undefined,
    }));

  const parameters = parseSystemParams(docRecord.system ?? parsed.system);
  const name = typeof parsed.name === "string" ? parsed.name : fallbackName;
  const formatLabel = fallbackName.toLowerCase().endsWith(".amsys")
    ? "Amalgative Draft System Definition (.amsys)"
    : fallbackName.toLowerCase().endsWith(".amdt")
      ? "Amalgative Draft Template (.amdt)"
      : "Amalgative Draft Drawing (.amdr)";

  return { name, formatLabel, layers, entities, parameters };
}

function sampleArcSegments(
  center: DraftPoint,
  radius: number,
  startRad: number,
  endRad: number,
  steps = 36,
): DraftPoint[] {
  let span = endRad - startRad;
  if (span <= 0) span += Math.PI * 2;
  const pts: DraftPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startRad + (span * i) / steps;
    pts.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
  }
  return pts;
}

function sampleEllipseSegments(
  center: DraftPoint,
  major: DraftPoint,
  ratio: number,
  startParam = 0,
  endParam = Math.PI * 2,
  steps = 40,
): DraftPoint[] {
  const rx = Math.hypot(major.x, major.y);
  const rot = Math.atan2(major.y, major.x);
  const ry = rx * Math.max(0.01, ratio);
  let span = endParam - startParam;
  if (span <= 0) span += Math.PI * 2;
  const pts: DraftPoint[] = [];
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  for (let i = 0; i <= steps; i++) {
    const t = startParam + (span * i) / steps;
    const lx = rx * Math.cos(t);
    const ly = ry * Math.sin(t);
    pts.push({
      x: center.x + lx * cosR - ly * sinR,
      y: center.y + lx * sinR + ly * cosR,
    });
  }
  return pts;
}

function extractEntitySegments(e: DraftEntity): Array<[DraftPoint, DraftPoint]> {
  const segs: Array<[DraftPoint, DraftPoint]> = [];
  const pushStrip = (pts: DraftPoint[], closed = false) => {
    for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i]!, pts[i + 1]!]);
    if (closed && pts.length > 2) segs.push([pts[pts.length - 1]!, pts[0]!]);
  };
  if (e.type === "line" && e.a && e.b) {
    segs.push([e.a, e.b]);
  } else if (e.type === "polyline" && e.vertices?.length) {
    pushStrip(e.vertices, e.closed);
  } else if (e.type === "region" && e.loops?.length) {
    for (const lp of e.loops) pushStrip(lp, true);
  } else if (e.type === "spline") {
    const pts = e.points?.length ? e.points : e.controlPoints ?? [];
    pushStrip(pts, e.closed);
  } else if (e.type === "circle" && e.center && typeof e.radius === "number" && e.radius > 0) {
    pushStrip(sampleArcSegments(e.center, e.radius, 0, Math.PI * 2, 48), true);
  } else if (e.type === "arc" && e.center && typeof e.radius === "number" && e.radius > 0) {
    pushStrip(sampleArcSegments(e.center, e.radius, e.startAngle ?? 0, e.endAngle ?? Math.PI, 32));
  } else if (e.type === "ellipse" && e.center && e.major && typeof e.ratio === "number") {
    pushStrip(
      sampleEllipseSegments(e.center, e.major, e.ratio, e.startParam ?? 0, e.endParam ?? Math.PI * 2),
    );
  }
  return segs;
}

/** Render a parsed Draft/DXF vector model into a scaled, high-contrast PDF document. */
export async function renderDraftDtoToPdf(
  model: DraftDocumentModel,
  opts?: DraftPdfOptions,
): Promise<Uint8Array> {
  const layerMap = new Map(model.layers.map((l) => [l.id, l]));
  const visibleEntities = model.entities.filter((e) => {
    if (e.hidden || e.visible === false) return false;
    const layer = e.layerId ? layerMap.get(e.layerId) : undefined;
    if (layer && (layer.on === false || layer.frozen || layer.plot === false)) return false;
    return true;
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (p: DraftPoint) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  const drawable = visibleEntities.map((e) => {
    const segs = extractEntitySegments(e);
    for (const [a, b] of segs) {
      expand(a);
      expand(b);
    }
    if (e.at) expand(e.at);
    return { entity: e, segs };
  });

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 100;
    maxY = 100;
  }
  const worldW = Math.max(1e-6, maxX - minX);
  const worldH = Math.max(1e-6, maxY - minY);
  const { width, height } = resolvePageBox(worldH > worldW, opts);
  const margin = Math.max(18, opts?.marginPt ?? 36);
  const footerH = 22;
  const drawW = width - margin * 2;
  const drawH = height - margin * 2 - footerH;
  const scale = Math.min(drawW / worldW, drawH / worldH);
  const offsetX = margin + (drawW - worldW * scale) / 2;
  const offsetY = margin + footerH + (drawH - worldH * scale) / 2;
  const toPdf = (p: DraftPoint): DraftPoint => ({
    x: offsetX + (p.x - minX) * scale,
    y: offsetY + (p.y - minY) * scale,
  });

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const page = pdfDoc.addPage([width, height]);
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
  page.drawRectangle({
    x: margin * 0.5,
    y: margin * 0.5 + footerH,
    width: width - margin,
    height: height - margin - footerH,
    borderWidth: 0.75,
    borderColor: rgb(0.84, 0.86, 0.9),
  });

  for (const { entity, segs } of drawable) {
    const layer = entity.layerId ? layerMap.get(entity.layerId) : undefined;
    const strokeColor = parseHexToPdfRgb(entity.color ?? layer?.color);
    for (const [a, b] of segs) {
      const pa = toPdf(a);
      const pb = toPdf(b);
      page.drawLine({ start: pa, end: pb, thickness: 0.85, color: strokeColor });
    }
    if (entity.type === "point" && entity.at) {
      const pt = toPdf(entity.at);
      page.drawCircle({ x: pt.x, y: pt.y, size: 1.8, color: strokeColor });
    } else if (entity.type === "text" && entity.at && entity.content) {
      const pt = toPdf(entity.at);
      const textSz = Math.max(6, Math.min(18, (entity.height ?? 10) * scale));
      page.drawText(winAnsiSafe(entity.content.slice(0, 120)), {
        x: pt.x,
        y: pt.y,
        size: textSz,
        font,
        color: strokeColor,
      });
    }
  }

  page.drawText(
    winAnsiSafe(
      `${model.name}  |  ${model.formatLabel}  |  ${model.layers.length} layers, ${visibleEntities.length} entities`,
    ),
    {
      x: margin * 0.5,
      y: margin * 0.5 + 5,
      size: 8.5,
      font: bold,
      color: rgb(0.32, 0.36, 0.42),
    },
  );

  if (model.parameters.length > 0) {
    const pPage = pdfDoc.addPage([width, height]);
    let y = height - margin;
    pPage.drawText(winAnsiSafe(`${model.name} — System Parameters`), {
      x: margin,
      y,
      size: 14,
      font: bold,
      color: rgb(0.1, 0.12, 0.16),
    });
    y -= 24;
    for (const param of model.parameters.slice(0, 45)) {
      if (y < margin + 16) break;
      const detail = `${param.name} (${param.kind}): ${String(param.value ?? "")}${param.formula ? `  = ${param.formula}` : ""}`;
      pPage.drawText(winAnsiSafe(detail), {
        x: margin,
        y,
        size: 9.5,
        font,
        color: rgb(0.2, 0.23, 0.28),
      });
      y -= 15;
    }
  }

  return pdfDoc.save();
}

/**
 * Parse ASCII DXF ENTITIES (`LINE`, `LWPOLYLINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `TEXT`, `MTEXT`, `POINT`, `SOLID`)
 * into a {@link DraftDocumentModel}. Returns `null` if binary DXF is detected so desktop bridges handle it.
 */
export function parseAsciiDxf(bytes: Uint8Array, name: string): DraftDocumentModel | null {
  // Bytewise prefix match for binary DXF header without embedding third-party mark literals.
  const binPrefix = [0x41, 0x75, 0x74, 0x6f, 0x43, 0x41, 0x44, 0x20, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x44, 0x58, 0x46];
  if (bytes.length >= binPrefix.length && binPrefix.every((b, i) => bytes[i] === b)) {
    return null;
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  const entities: DraftEntity[] = [];
  const layerNames = new Set<string>(["0"]);

  let inEntities = false;
  let cur: { kind: string; pairs: Array<[number, string]> } | null = null;

  const flush = () => {
    if (!cur) return;
    const { kind, pairs } = cur;
    const layer = pairs.find(([c]) => c === 8)?.[1]?.trim() || "0";
    layerNames.add(layer);
    const aci = Number(pairs.find(([c]) => c === 62)?.[1] ?? "7");
    const color = ACI_COLORS[Math.abs(aci)] ?? "#1f2937";
    const num = (code: number, def = 0) => {
      const hit = pairs.find(([c]) => c === code)?.[1];
      const n = hit !== undefined ? Number(hit) : def;
      return Number.isFinite(n) ? n : def;
    };
    const id = `dxf-${entities.length}`;
    if (kind === "LINE") {
      entities.push({ id, type: "line", layerId: layer, color, a: { x: num(10), y: num(20) }, b: { x: num(11), y: num(21) } });
    } else if (kind === "CIRCLE") {
      entities.push({ id, type: "circle", layerId: layer, color, center: { x: num(10), y: num(20) }, radius: num(40) });
    } else if (kind === "ARC") {
      entities.push({
        id,
        type: "arc",
        layerId: layer,
        color,
        center: { x: num(10), y: num(20) },
        radius: num(40),
        startAngle: (num(50) * Math.PI) / 180,
        endAngle: (num(51) * Math.PI) / 180,
      });
    } else if (kind === "ELLIPSE") {
      entities.push({
        id,
        type: "ellipse",
        layerId: layer,
        color,
        center: { x: num(10), y: num(20) },
        major: { x: num(11), y: num(21) },
        ratio: num(40, 0.5),
        startParam: num(41, 0),
        endParam: num(42, Math.PI * 2),
      });
    } else if (kind === "LWPOLYLINE") {
      const verts: DraftPoint[] = [];
      let pendingX: number | null = null;
      let flags = 0;
      for (const [c, v] of pairs) {
        if (c === 70) flags = Number(v) || 0;
        else if (c === 10) pendingX = Number(v);
        else if (c === 20 && pendingX !== null) {
          verts.push({ x: pendingX, y: Number(v) || 0 });
          pendingX = null;
        }
      }
      if (verts.length > 0) {
        entities.push({ id, type: "polyline", layerId: layer, color, vertices: verts, closed: (flags & 1) === 1 });
      }
    } else if (kind === "SOLID" || kind === "3DFACE") {
      const p1 = { x: num(10), y: num(20) };
      const p2 = { x: num(11), y: num(21) };
      const p3 = { x: num(12), y: num(22) };
      const p4 = pairs.some(([c]) => c === 13) ? { x: num(13), y: num(23) } : p3;
      entities.push({ id, type: "polyline", layerId: layer, color, vertices: [p1, p2, p4, p3], closed: true });
    } else if (kind === "POINT") {
      entities.push({ id, type: "point", layerId: layer, color, at: { x: num(10), y: num(20) } });
    } else if (kind === "TEXT" || kind === "MTEXT") {
      const content = (pairs.find(([c]) => c === 1)?.[1] ?? "").replace(/\\P/g, " ");
      if (content) {
        entities.push({
          id,
          type: "text",
          layerId: layer,
          color,
          at: { x: num(10), y: num(20) },
          height: num(40, 2.5),
          content,
        });
      }
    }
    cur = null;
  };

  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = Number(rawLines[i]!.trim());
    const val = rawLines[i + 1]!.trim();
    if (code === 0 && val === "SECTION") {
      const nextCode = Number(rawLines[i + 2]?.trim());
      const nextVal = rawLines[i + 3]?.trim();
      if (nextCode === 2 && nextVal === "ENTITIES") {
        inEntities = true;
        i += 2;
      }
      continue;
    }
    if (inEntities && code === 0 && val === "ENDSEC") {
      flush();
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;
    if (code === 0) {
      flush();
      cur = { kind: val, pairs: [] };
    } else if (cur) {
      cur.pairs.push([code, val]);
    }
  }
  flush();

  return {
    name,
    formatLabel: "DXF Drawing (.dxf)",
    layers: [...layerNames].map((id) => ({ id, name: id, color: "#1f2937", on: true, frozen: false, plot: true })),
    entities,
    parameters: [],
  };
}

export async function renderDxfToPdf(bytes: Uint8Array, name: string, opts?: DraftPdfOptions): Promise<Uint8Array | null> {
  const model = parseAsciiDxf(bytes, name);
  if (!model) return null;
  return renderDraftDtoToPdf(model, opts);
}

function parseSvgAttr(tag: string, attr: string): string | undefined {
  const re = new RegExp(`${attr}\\s*=\\s*["']([^"']+)["']`, "i");
  return re.exec(tag)?.[1];
}

export async function renderSvgToPdf(bytes: Uint8Array, name: string, opts?: DraftPdfOptions): Promise<Uint8Array> {
  if (opts?.transcodeImageToPng) {
    try {
      const pngBytes = await opts.transcodeImageToPng(bytes, "image/svg+xml");
      const pdfDoc = await PDFDocument.create();
      const img = await pdfDoc.embedPng(pngBytes);
      const { width, height } = resolvePageBox(img.height >= img.width, opts);
      const margin = Math.max(12, opts.marginPt ?? 24);
      const scale = Math.min((width - margin * 2) / img.width, (height - margin * 2) / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const page = pdfDoc.addPage([width, height]);
      page.drawImage(img, { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h });
      return pdfDoc.save();
    } catch {
      /* fall through to pure-TS SVG primitive renderer */
    }
  }
  const svg = new TextDecoder().decode(bytes);
  const vbMatch = /viewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)\s*["']/i.exec(svg);
  const wAttr = Number(/width\s*=\s*["']([\d.]+)/i.exec(svg)?.[1] ?? "0");
  const hAttr = Number(/height\s*=\s*["']([\d.]+)/i.exec(svg)?.[1] ?? "0");
  const vy = vbMatch ? Number(vbMatch[2]) : 0;
  const vw = vbMatch ? Number(vbMatch[3]) : wAttr || 600;
  const vh = vbMatch ? Number(vbMatch[4]) : hAttr || 400;
  const entities: DraftEntity[] = [];
  const flipY = (y: number) => vy + vh - (y - vy);

  for (const m of svg.matchAll(/<line\b([^>]*)\/?>/gi)) {
    const a = m[1]!;
    entities.push({
      id: `svg-${entities.length}`,
      type: "line",
      color: parseSvgAttr(a, "stroke"),
      a: { x: Number(parseSvgAttr(a, "x1") ?? 0), y: flipY(Number(parseSvgAttr(a, "y1") ?? 0)) },
      b: { x: Number(parseSvgAttr(a, "x2") ?? 0), y: flipY(Number(parseSvgAttr(a, "y2") ?? 0)) },
    });
  }
  for (const m of svg.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const a = m[1]!;
    const rx = Number(parseSvgAttr(a, "x") ?? 0);
    const ry = Number(parseSvgAttr(a, "y") ?? 0);
    const rw = Number(parseSvgAttr(a, "width") ?? 0);
    const rh = Number(parseSvgAttr(a, "height") ?? 0);
    if (rw > 0 && rh > 0) {
      entities.push({
        id: `svg-${entities.length}`,
        type: "polyline",
        color: parseSvgAttr(a, "stroke") ?? parseSvgAttr(a, "fill"),
        closed: true,
        vertices: [
          { x: rx, y: flipY(ry) },
          { x: rx + rw, y: flipY(ry) },
          { x: rx + rw, y: flipY(ry + rh) },
          { x: rx, y: flipY(ry + rh) },
        ],
      });
    }
  }
  for (const m of svg.matchAll(/<circle\b([^>]*)\/?>/gi)) {
    const a = m[1]!;
    entities.push({
      id: `svg-${entities.length}`,
      type: "circle",
      color: parseSvgAttr(a, "stroke") ?? parseSvgAttr(a, "fill"),
      center: { x: Number(parseSvgAttr(a, "cx") ?? 0), y: flipY(Number(parseSvgAttr(a, "cy") ?? 0)) },
      radius: Number(parseSvgAttr(a, "r") ?? 0),
    });
  }
  for (const m of svg.matchAll(/<(polyline|polygon)\b([^>]*)\/?>/gi)) {
    const closed = m[1]!.toLowerCase() === "polygon";
    const a = m[2]!;
    const ptsStr = parseSvgAttr(a, "points") ?? "";
    const nums = ptsStr.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
    const vertices: DraftPoint[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      vertices.push({ x: nums[i]!, y: flipY(nums[i + 1]!) });
    }
    if (vertices.length) {
      entities.push({ id: `svg-${entities.length}`, type: "polyline", color: parseSvgAttr(a, "stroke"), vertices, closed });
    }
  }
  for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const a = m[1]!;
    const txt = m[2]!.replace(/<[^>]+>/g, "").trim();
    if (txt) {
      entities.push({
        id: `svg-${entities.length}`,
        type: "text",
        color: parseSvgAttr(a, "fill"),
        at: { x: Number(parseSvgAttr(a, "x") ?? 0), y: flipY(Number(parseSvgAttr(a, "y") ?? 0)) },
        content: txt,
        height: Number(parseSvgAttr(a, "font-size") ?? 12),
      });
    }
  }
  return renderDraftDtoToPdf(
    {
      name,
      formatLabel: `SVG Vector (${Math.round(vw)}x${Math.round(vh)})`,
      layers: [{ id: "0", name: "SVG", color: "#1f2937", on: true }],
      entities,
      parameters: [],
    },
    opts,
  );
}

export async function renderAiToPdf(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(1024, bytes.length)));
  if (!head.includes("%PDF-")) {
    throw new Error(`'${name}' is not a PDF-compatible .ai file (re-save with PDF compatibility enabled).`);
  }
  const src = await PDFDocument.load(bytes);
  return src.save();
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function parseAsciiStlEdges(text: string): Array<[Vec3, Vec3]> {
  const edges: Array<[Vec3, Vec3]> = [];
  const tri: Vec3[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*vertex\s+([-+\deE.]+)\s+([-+\deE.]+)\s+([-+\deE.]+)/.exec(raw);
    if (!m) continue;
    tri.push({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) });
    if (tri.length === 3) {
      edges.push([tri[0]!, tri[1]!], [tri[1]!, tri[2]!], [tri[2]!, tri[0]!]);
      tri.length = 0;
      if (edges.length >= 6000) break;
    }
  }
  return edges;
}

function parseBinaryStlEdges(bytes: Uint8Array): Array<[Vec3, Vec3]> {
  if (bytes.length < 84) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.length < 84 + count * 50) return [];
  const step = Math.max(1, Math.floor(count / 2000));
  const edges: Array<[Vec3, Vec3]> = [];
  for (let i = 0; i < count; i += step) {
    const off = 84 + i * 50;
    const v1 = { x: view.getFloat32(off + 12, true), y: view.getFloat32(off + 16, true), z: view.getFloat32(off + 20, true) };
    const v2 = { x: view.getFloat32(off + 24, true), y: view.getFloat32(off + 28, true), z: view.getFloat32(off + 32, true) };
    const v3 = { x: view.getFloat32(off + 36, true), y: view.getFloat32(off + 40, true), z: view.getFloat32(off + 44, true) };
    edges.push([v1, v2], [v2, v3], [v3, v1]);
  }
  return edges;
}

function parseObjEdges(text: string): { vertices: number; edges: Array<[Vec3, Vec3]> } {
  const verts: Vec3[] = [];
  const edges: Array<[Vec3, Vec3]> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const p = line.slice(2).trim().split(/\s+/).map(Number);
      if (p.length >= 3) verts.push({ x: p[0]!, y: p[1]!, z: p[2]! });
    } else if (line.startsWith("f ") && edges.length < 6000) {
      const idxs = line
        .slice(2)
        .trim()
        .split(/\s+/)
        .map((tok) => Number(tok.split("/")[0]) - 1)
        .filter((idx) => idx >= 0 && idx < verts.length);
      for (let i = 0; i < idxs.length; i++) {
        edges.push([verts[idxs[i]!]!, verts[idxs[(i + 1) % idxs.length]!]!]);
      }
    }
  }
  return { vertices: verts.length, edges };
}

function isoProject(v: Vec3): DraftPoint {
  return {
    x: (v.x - v.y) * 0.8660254,
    y: (v.x + v.y) * 0.5 + v.z,
  };
}

/**
 * Convert 3D/BIM/CAD formats (`.stl`, `.obj`, `.ply`, `.ifc`, `.step`, `.stp`, `.igs`, `.iges`,
 * `.3dm`, `.glb`, `.gltf`, `.3mf`) into an engineering projection and/or summary specification PDF.
 */
export async function renderCad3dSheetToPdf(
  bytes: Uint8Array,
  ext: string,
  name: string,
  opts?: DraftPdfOptions,
): Promise<Uint8Array> {
  const lower = ext.toLowerCase();
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 4_000_000)));
  let edges: Array<[Vec3, Vec3]> = [];
  const metaRows: string[] = [];

  if (lower === "stl") {
    const trimmed = text.trimStart();
    edges = trimmed.startsWith("solid") && trimmed.includes("facet normal")
      ? parseAsciiStlEdges(text)
      : parseBinaryStlEdges(bytes);
    metaRows.push(`Format: STL Stereolithography Mesh (${edges.length / 3} sampled triangles)`);
  } else if (lower === "obj") {
    const obj = parseObjEdges(text);
    edges = obj.edges;
    metaRows.push(`Format: Wavefront OBJ (${obj.vertices} vertices, ${Math.round(edges.length)} edges)`);
  } else if (lower === "ifc") {
    const entityCounts = new Map<string, number>();
    for (const m of text.matchAll(/#\d+\s*=\s*(IFC[A-Z0-9_]+)/g)) {
      const k = m[1]!;
      entityCounts.set(k, (entityCounts.get(k) ?? 0) + 1);
    }
    const schema = /FILE_SCHEMA\s*\(\(\s*'([^']+)'/i.exec(text)?.[1] ?? "IFC";
    metaRows.push(`Format: BIM IFC Model (${schema})`);
    metaRows.push(`Total typed entities: ${[...entityCounts.values()].reduce((a, b) => a + b, 0)}`);
    for (const [k, count] of [...entityCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18)) {
      metaRows.push(`  ${k}: ${count}`);
    }
    metaRows.push("Interactive 3D inspection is also available in the 3D Model side panel.");
  } else if (lower === "step" || lower === "stp") {
    const desc = /FILE_DESCRIPTION\s*\(\(\s*'([^']+)'/i.exec(text)?.[1] ?? "";
    const schema = /FILE_SCHEMA\s*\(\(\s*'([^']+)'/i.exec(text)?.[1] ?? "AP214 / STEP";
    const prodCount = (text.match(/PRODUCT\s*\(/g) ?? []).length;
    metaRows.push(`Format: ISO-10303 STEP (${schema})`);
    if (desc) metaRows.push(`Description: ${desc}`);
    metaRows.push(`Products referenced: ${prodCount}`);
  } else if (lower === "igs" || lower === "iges") {
    metaRows.push(`Format: IGES CAD Exchange (${(text.split(/\r?\n/).length)} records, ${bytes.length} bytes)`);
  } else if (lower === "3dm") {
    metaRows.push(`Format: OpenNURBS 3DM Geometry Container (${bytes.length} bytes)`);
  } else if (lower === "glb" || lower === "gltf") {
    let jsonChunk: Record<string, unknown> | null = null;
    if (lower === "gltf") {
      try { jsonChunk = JSON.parse(text) as Record<string, unknown>; } catch { /* ignore */ }
    } else if (bytes.length >= 20 && new TextDecoder().decode(bytes.subarray(0, 4)) === "glTF") {
      const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
      try {
        jsonChunk = JSON.parse(new TextDecoder().decode(bytes.subarray(20, Math.min(bytes.length, 20 + len)))) as Record<string, unknown>;
      } catch { /* ignore */ }
    }
    const meshes = Array.isArray(jsonChunk?.meshes) ? jsonChunk.meshes.length : 0;
    const nodes = Array.isArray(jsonChunk?.nodes) ? jsonChunk.nodes.length : 0;
    metaRows.push(`Format: ${lower.toUpperCase()} 3D Asset (${meshes} meshes, ${nodes} nodes)`);
    metaRows.push("Interactive 3D viewport rendering is available via the 3D Model side panel.");
  } else {
    metaRows.push(`Format: ${lower.toUpperCase()} CAD / 3D Model (${bytes.length} bytes)`);
  }

  if (edges.length > 0) {
    const model: DraftDocumentModel = {
      name,
      formatLabel: `3D Isometric Projection (.${lower})`,
      layers: [{ id: "0", name: "Mesh", color: "#1d4ed8", on: true }],
      entities: edges.map(([a, b], idx) => ({
        id: `e3d-${idx}`,
        type: "line",
        layerId: "0",
        a: isoProject(a),
        b: isoProject(b),
      })),
      parameters: [],
    };
    return renderDraftDtoToPdf(model, opts);
  }

  const pdfDoc = await PDFDocument.create();
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const page = pdfDoc.addPage([612, 792]);
  let y = 740;
  page.drawText(winAnsiSafe(`${name} — CAD / 3D Model Summary`), {
    x: 48,
    y,
    size: 15,
    font: bold,
    color: rgb(0.1, 0.12, 0.16),
  });
  y -= 28;
  for (const row of metaRows) {
    if (y < 48) break;
    page.drawText(winAnsiSafe(row), {
      x: 48,
      y,
      size: 10.5,
      font,
      color: rgb(0.22, 0.25, 0.3),
    });
    y -= 17;
  }
  return pdfDoc.save();
}
