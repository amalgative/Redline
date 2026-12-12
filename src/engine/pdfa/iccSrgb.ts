/**
 * `spec.md` §58.1.1 — an sRGB ICC profile, GENERATED rather than shipped.
 *
 * ⚠ Why generated: PDF/A's output intent needs a real ICC profile, and the
 * profiles one would copy (Apple's, the ICC's own sRGB2014) come with licence text
 * that would then ride inside every archived drawing. The numbers that define sRGB
 * are a standard (IEC 61966-2-1) and this writes them into an ICC v2 display
 * profile directly: D50 colorants (Bradford-adapted, as ICC requires) and the sRGB
 * transfer curve sampled at 1024 points.
 *
 * ⚠ The structure is ICC.1:2001-04 (v2.1): 128-byte header, tag table, tags each
 * 4-byte aligned. veraPDF parses the header (size, class, colour space, PCS,
 * version) — `pdfa.veraPdf.test.ts` is what proves a reader accepts it.
 */

const D50 = [0.9642, 1.0, 0.8249] as const;
/** sRGB primaries adapted to D50 — the colorant tags of every sRGB ICC profile. */
const COLORANTS = {
  rXYZ: [0.4360747, 0.2225045, 0.0139322],
  gXYZ: [0.3850649, 0.7168786, 0.0971045],
  bXYZ: [0.1430804, 0.0606169, 0.7141733],
} as const;

/** The sRGB electro-optical transfer function: encoded 0-1 → linear 0-1. */
export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

class Writer {
  private bytes: number[] = [];
  get length() {
    return this.bytes.length;
  }
  u8(v: number) {
    this.bytes.push(v & 0xff);
  }
  u16(v: number) {
    this.u8(v >> 8);
    this.u8(v);
  }
  u32(v: number) {
    this.u16((v >>> 16) & 0xffff);
    this.u16(v & 0xffff);
  }
  s15f16(v: number) {
    this.u32(Math.round(v * 65536) >>> 0);
  }
  ascii(s: string) {
    for (const ch of s) this.u8(ch.charCodeAt(0));
  }
  pad4() {
    while (this.bytes.length % 4) this.u8(0);
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
  }
  out() {
    return new Uint8Array(this.bytes);
  }
}

function xyzTag(xyz: readonly number[]): Uint8Array {
  const w = new Writer();
  w.ascii("XYZ ");
  w.zeros(4);
  for (const v of xyz) w.s15f16(v);
  return w.out();
}

function curveTag(): Uint8Array {
  const w = new Writer();
  w.ascii("curv");
  w.zeros(4);
  const n = 1024;
  w.u32(n);
  for (let i = 0; i < n; i++) w.u16(Math.round(srgbToLinear(i / (n - 1)) * 65535));
  return w.out();
}

function textTag(s: string): Uint8Array {
  const w = new Writer();
  w.ascii("text");
  w.zeros(4);
  w.ascii(s);
  w.u8(0);
  return w.out();
}

/** ICC v2 `textDescriptionType`: ASCII, then empty Unicode and ScriptCode parts. */
function descTag(s: string): Uint8Array {
  const w = new Writer();
  w.ascii("desc");
  w.zeros(4);
  w.u32(s.length + 1);
  w.ascii(s);
  w.u8(0);
  w.u32(0); // Unicode language code
  w.u32(0); // Unicode count
  w.u16(0); // ScriptCode code
  w.u8(0); // ScriptCode count
  w.zeros(67);
  return w.out();
}

/** An ICC v2 sRGB display profile. Deterministic: the same bytes every call. */
export function srgbIccProfile(): Uint8Array {
  const curve = curveTag();
  const tags: [string, Uint8Array][] = [
    ["desc", descTag("sRGB IEC61966-2.1")],
    ["cprt", textTag("No copyright, use freely")],
    ["wtpt", xyzTag(D50)],
    ["rXYZ", xyzTag(COLORANTS.rXYZ)],
    ["gXYZ", xyzTag(COLORANTS.gXYZ)],
    ["bXYZ", xyzTag(COLORANTS.bXYZ)],
    // ⚠ The three TRC tags SHARE one curve's bytes (one offset), as ICC allows.
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];
  // Lay out tag data after the header and tag table, sharing identical buffers.
  const tableEnd = 128 + 4 + 12 * tags.length;
  const placed = new Map<Uint8Array, number>();
  const body = new Writer();
  const entries: [string, number, number][] = [];
  let at = tableEnd;
  while (at % 4) at++;
  const bodyStart = at;
  for (const [sig, data] of tags) {
    let off = placed.get(data);
    if (off === undefined) {
      off = bodyStart + body.length;
      for (const b of data) body.u8(b);
      body.pad4();
      placed.set(data, off);
    }
    entries.push([sig, off, data.length]);
  }
  const size = bodyStart + body.length;

  const w = new Writer();
  // ── header (128 bytes)
  w.u32(size);
  w.zeros(4); // preferred CMM
  w.u32(0x02100000); // version 2.1.0
  w.ascii("mntr"); // display device class
  w.ascii("RGB ");
  w.ascii("XYZ ");
  w.zeros(12); // date/time
  w.ascii("acsp");
  w.zeros(4); // primary platform
  w.zeros(4); // flags
  w.zeros(4); // manufacturer
  w.zeros(4); // model
  w.zeros(8); // attributes
  w.u32(0); // rendering intent: perceptual
  w.s15f16(D50[0]);
  w.s15f16(D50[1]);
  w.s15f16(D50[2]);
  w.zeros(4); // creator
  w.zeros(44); // profile ID (v2: zero) + reserved
  // ── tag table
  w.u32(tags.length);
  for (const [sig, off, len] of entries) {
    w.ascii(sig);
    w.u32(off);
    w.u32(len);
  }
  while (w.length < bodyStart) w.u8(0);
  const head = w.out();
  const out = new Uint8Array(size);
  out.set(head, 0);
  out.set(body.out(), bodyStart);
  return out;
}
