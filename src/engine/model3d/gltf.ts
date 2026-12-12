/**
 * glTF 2.0 / GLB — the **container**, read headlessly.
 *
 * §H10.1's decision table has three rows and only one of them says render:
 * *"glTF / GLB: Parse and render — three.js (MIT). The practical interchange
 * format."* three.js does the GEOMETRY; this module does everything that has to
 * be answerable **without a WebGL context** — whether the bytes are glTF at all,
 * what the file says it contains, and the scene's node tree.
 *
 * ## ⚠⚠ Why a second reader exists beside three.js's GLTFLoader
 *
 * Not redundancy — a different question, asked where the other one cannot be.
 * `GLTFLoader` needs a DOM and returns meshes; it cannot run under `node --test`
 * and it cannot tell a panel *"this is not glTF"* without first trying to build
 * a scene. Three things depend on that distinction:
 *
 * - **Refusal.** §H10.1's whole posture is that we say honestly what we can and
 *   cannot do. A file that is not glTF must be refused with a reason, and that
 *   reason must be produced by something a test can drive.
 * - **The node tree.** §H10.3: *"Driven by whatever we could actually parse —
 *   IFC property sets or glTF extras."* A glTF node's `extras` is exactly where
 *   an IFC→glTF exporter puts its property sets, and reading them is JSON, not
 *   geometry.
 * - **The counts the panel states.** A viewer that renders nothing and says
 *   nothing is indistinguishable from a broken one.
 *
 * ⚠ **Nothing here decodes a buffer.** Positions, indices and materials are
 * three.js's job. This reads the JSON chunk and the container framing, and it
 * stops there — so a defect in here can never be mistaken for a rendering bug
 * and vice versa. `describeGltf` is the sentence; `sceneTree` is the tree; the
 * mesh is somebody else's.
 *
 * ⚠ **`:420` IS NOT THIS.** `Feature_list.md:420` asks that a 3D PDF be CREATED
 * from U3D and IFC — writing U3D into a PDF. Reading glTF is additional
 * capability (owner, 2026-09-19: Redline may go beyond the reference editor's features) and
 * discharges nothing on that line. See `docs/3D_SCOPE.md` §4.
 */

import type { BimNode } from "./tree.ts";
export { flattenNodes } from "./tree.ts";

/** The GLB magic, `glTF` in ASCII, little-endian at byte 0. */
const GLB_MAGIC = 0x46546c67;
/** Chunk type `JSON`. */
const CHUNK_JSON = 0x4e4f534a;
/** Chunk type `BIN\0`. */
const CHUNK_BIN = 0x004e4942;

/** How the bytes were packaged. */
export type GltfContainer = "glb" | "gltf";

/**
 * One node of the scene — **`spec_hard.md` §H10.3's `BimNode`, plus a mesh index.**
 *
 * ⚠⚠ It EXTENDS the shared shape rather than restating it. `tree.ts` holds the
 * one tree this product has, and `ifc.ts` fills the same one from an IFC's
 * spatial hierarchy: §H10.3's *"driven by whatever we could actually parse —
 * IFC property sets or glTF extras"* is a statement about SOURCES, not a licence
 * for two trees.
 *
 * ⚠ `properties` is a glTF `extras` object FLATTENED ONE LEVEL, and only its
 * scalar entries survive. An exporter writes arbitrarily deep JSON there and a
 * property row is a label and a value; rendering `[object Object]` in a tree
 * would be worse than omitting the key. `extraKeysDropped` counts what was left
 * out, so the panel can say so rather than implying the list is complete.
 *
 * ⚠ `ifcType` is never set here. A glTF node has no type; an IFC→glTF exporter
 * that writes `IfcType` into `extras` lands it in `properties` like any other
 * extra, which is a property the FILE carries and not a type this reader knows.
 */
export interface GltfNode extends BimNode {
  /** Stable within one file: the node's index, as `node:<i>`. */
  id: string;
  /** The node's own `mesh` index, when it has one. */
  mesh: number | null;
  children: GltfNode[];
}

/** What a glTF file says about itself. */
export interface GltfSummary {
  container: GltfContainer;
  /** `asset.version`, verbatim. */
  version: string;
  /** `asset.generator`, when present. */
  generator: string | null;
  nodeCount: number;
  meshCount: number;
  /** Total `mesh.primitives` across every mesh — what actually gets drawn. */
  primitiveCount: number;
  materialCount: number;
  /** Bytes of the GLB `BIN` chunk, or 0 for a `.gltf` with external buffers. */
  binaryByteLength: number;
  /** The default scene's roots, or every unparented node when there is no scene. */
  roots: GltfNode[];
  /** Extension names the file declares as REQUIRED (`extensionsRequired`). */
  extensionsRequired: string[];
}

/** Why a file could not be read — a sentence for the panel, never a throw. */
export interface GltfRefusal {
  ok: false;
  reason: string;
}

export type GltfRead = ({ ok: true } & GltfSummary) | GltfRefusal;

const refuse = (reason: string): GltfRefusal => ({ ok: false, reason });

/**
 * Read glTF 2.0 bytes — GLB (binary) or `.gltf` (JSON).
 *
 * ⚠⚠ **It NEVER throws.** Every caller is a UI reacting to a file a user
 * chose, and a parser that throws turns a bad file into a blank panel. The
 * refusal carries the reason instead, which is the same shape
 * `model3d.ts`/`encryption.ts` already use: read a name, believe nothing else,
 * say what was found.
 */
export function readGltf(bytes: Uint8Array): GltfRead {
  try {
    const looksBinary =
      bytes.length >= 4 &&
      new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === GLB_MAGIC;
    return looksBinary ? readGlb(bytes) : readJsonGltf(bytes);
  } catch (e) {
    return refuse(`not readable as glTF: ${(e as Error)?.message ?? String(e)}`);
  }
}

/**
 * GLB framing: a 12-byte header then length-prefixed chunks.
 *
 * ⚠ The header's `length` is checked against the actual byte count. A truncated
 * download is the commonest bad 3D file there is, and it otherwise surfaces as
 * a JSON parse error whose message says nothing about the real problem.
 */
function readGlb(bytes: Uint8Array): GltfRead {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12) return refuse("GLB header is truncated (under 12 bytes)");
  const version = view.getUint32(4, true);
  const declared = view.getUint32(8, true);
  if (version !== 2) return refuse(`GLB version ${version} — only glTF 2.0 is read`);
  if (declared !== bytes.byteLength) {
    return refuse(`GLB is truncated: the header declares ${declared} bytes, the file has ${bytes.byteLength}`);
  }

  let at = 12;
  let json: string | null = null;
  let binLength = 0;
  while (at + 8 <= bytes.byteLength) {
    const chunkLength = view.getUint32(at, true);
    const chunkType = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + chunkLength > bytes.byteLength) {
      return refuse(`GLB chunk at byte ${at} runs past the end of the file`);
    }
    if (chunkType === CHUNK_JSON && json === null) {
      json = new TextDecoder().decode(bytes.subarray(start, start + chunkLength));
    } else if (chunkType === CHUNK_BIN) {
      binLength = chunkLength;
    }
    // ⚠ Chunks are 4-byte aligned. Advancing by the raw length walks into the
    // padding and reads a nonsense type, which looked like a corrupt file.
    at = start + chunkLength + ((4 - (chunkLength % 4)) % 4);
  }
  if (json === null) return refuse("GLB carries no JSON chunk");
  return summarize(JSON.parse(json), "glb", binLength);
}

function readJsonGltf(bytes: Uint8Array): GltfRead {
  const text = new TextDecoder().decode(bytes);
  // A refusal that names what it saw beats one that quotes a JSON parser.
  if (!/^\s*\{/.test(text)) return refuse("not glTF: no GLB magic and the bytes are not a JSON object");
  return summarize(JSON.parse(text), "gltf", 0);
}

type RawNode = {
  name?: unknown;
  mesh?: unknown;
  children?: unknown;
  extras?: unknown;
};

function summarize(doc: Record<string, unknown>, container: GltfContainer, binaryByteLength: number): GltfRead {
  const asset = (doc.asset ?? null) as { version?: unknown; generator?: unknown } | null;
  if (!asset || typeof asset.version !== "string") {
    return refuse("not glTF: the JSON has no `asset.version`");
  }
  // ⚠ Major version only. `2.0` and a future `2.1` are both glTF 2.
  if (!/^2(\.|$)/.test(asset.version)) {
    return refuse(`glTF ${asset.version} — only glTF 2.x is read`);
  }

  const nodes = Array.isArray(doc.nodes) ? (doc.nodes as RawNode[]) : [];
  const meshes = Array.isArray(doc.meshes) ? (doc.meshes as { primitives?: unknown }[]) : [];
  const materials = Array.isArray(doc.materials) ? doc.materials : [];
  const scenes = Array.isArray(doc.scenes) ? (doc.scenes as { nodes?: unknown }[]) : [];
  const required = Array.isArray(doc.extensionsRequired)
    ? (doc.extensionsRequired as unknown[]).filter((x): x is string => typeof x === "string")
    : [];

  const sceneIndex = typeof doc.scene === "number" ? doc.scene : 0;
  const rootIndices = pickRoots(scenes[sceneIndex]?.nodes, nodes);

  /**
   * ⚠ `seen` is per-walk and guards against a CYCLE. glTF forbids one, but a
   * file is whatever somebody wrote: a node listing itself as its own child
   * recurses until the stack dies, and a viewer must not be crashable by a
   * malformed file it was only asked to describe.
   */
  const seen = new Set<number>();
  const roots = rootIndices.map((i) => buildNode(i, nodes, seen)).filter((n): n is GltfNode => n !== null);

  return {
    ok: true,
    container,
    version: asset.version,
    generator: typeof asset.generator === "string" ? asset.generator : null,
    nodeCount: nodes.length,
    meshCount: meshes.length,
    primitiveCount: meshes.reduce((n, m) => n + (Array.isArray(m.primitives) ? m.primitives.length : 0), 0),
    materialCount: materials.length,
    binaryByteLength,
    roots,
    extensionsRequired: required,
  };
}

/**
 * The indices to start the walk from.
 *
 * ⚠ A glTF is allowed to have no `scenes` at all — it is then a library of
 * nodes rather than something to display. Falling back to *every unparented
 * node* means such a file still produces a tree instead of an empty panel,
 * which is the same honesty rule §H10.3 applies to a PRC we cannot read.
 */
function pickRoots(sceneNodes: unknown, nodes: RawNode[]): number[] {
  if (Array.isArray(sceneNodes)) {
    return sceneNodes.filter((n): n is number => typeof n === "number" && n >= 0 && n < nodes.length);
  }
  const parented = new Set<number>();
  for (const n of nodes) {
    if (!Array.isArray(n?.children)) continue;
    for (const c of n.children) if (typeof c === "number") parented.add(c);
  }
  return nodes.map((_, i) => i).filter((i) => !parented.has(i));
}

function buildNode(index: number, nodes: RawNode[], seen: Set<number>): GltfNode | null {
  const raw = nodes[index];
  if (!raw || seen.has(index)) return null;
  seen.add(index);
  const { properties, dropped } = scalarExtras(raw.extras);
  const children = (Array.isArray(raw.children) ? raw.children : [])
    .filter((c): c is number => typeof c === "number")
    .map((c) => buildNode(c, nodes, seen))
    .filter((n): n is GltfNode => n !== null);
  return {
    id: `node:${index}`,
    label: typeof raw.name === "string" && raw.name ? raw.name : `Node ${index}`,
    mesh: typeof raw.mesh === "number" ? raw.mesh : null,
    children,
    properties,
    extraKeysDropped: dropped,
  };
}

/** See {@link GltfNode.properties} for why non-scalars are counted, not rendered. */
function scalarExtras(extras: unknown): {
  properties: Record<string, string | number | boolean>;
  dropped: number;
} {
  const properties: Record<string, string | number | boolean> = {};
  let dropped = 0;
  if (!extras || typeof extras !== "object" || Array.isArray(extras)) return { properties, dropped };
  for (const [k, v] of Object.entries(extras as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") properties[k] = v;
    else dropped += 1;
  }
  return { properties, dropped };
}

/**
 * One line about a model, for the panel header.
 *
 * ⚠ It names the CONTAINER and the counts, and claims nothing about fidelity.
 * "Loaded" would be a claim about the render; these are facts about the file,
 * which is all this module can honestly speak to.
 */
export function describeGltf(g: GltfSummary): string {
  const bits = [
    `${g.container.toUpperCase()} · glTF ${g.version}`,
    `${g.meshCount} ${g.meshCount === 1 ? "mesh" : "meshes"}`,
    `${g.primitiveCount} ${g.primitiveCount === 1 ? "primitive" : "primitives"}`,
    `${g.nodeCount} ${g.nodeCount === 1 ? "node" : "nodes"}`,
  ];
  if (g.generator) bits.push(`from ${g.generator}`);
  return bits.join(" · ");
}
