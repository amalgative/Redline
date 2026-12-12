/**
 * A PDF carrying a `/3D` annotation — the fixture §H10 needs and the repo does
 * not have.
 *
 * ⚠⚠ **There is no 3D PDF in `fixtures/`, and §H10's whole claim is about what
 * happens to one.** §H10.1 says a PRC/U3D annotation is *"retained losslessly"*
 * and §H10.4 makes that testable: *"a save round-trips the PRC stream
 * byte-identically (the retain proof — hash the stream before and after)"*. A
 * claim of losslessness with nothing to lose is the "looks finished, does
 * nothing" ship this codebase keeps warning about, so the fixture is built here
 * — the same reasoning `encryptedFixture.ts` records for the encrypted case.
 *
 * ⚠ The 3D stream is NOT real PRC. It does not need to be: nothing in this
 * build parses it, and what is being proved is that the bytes survive
 * untouched. A recognisable payload makes the hash comparison legible when it
 * fails. Stated rather than implied, so nobody mistakes this for a PRC sample.
 */

const enc = (t: string) => new TextEncoder().encode(t);

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The 3D stream's payload, verbatim — hash this before and after a save. */
export const MODEL_3D_PAYLOAD = "PRC-LIKE-PAYLOAD-do-not-parse-me-0123456789";

/**
 * A one-page PDF with a `/Subtype /3D` annotation whose `/3DD` stream carries
 * {@link MODEL_3D_PAYLOAD}.
 *
 * `subtype` is parameterised so the U3D/PRC distinction can be exercised
 * without a second builder — they differ by a name, exactly as the encrypted
 * and rights-managed fixtures do.
 */
export function pdfWith3DAnnotation(opts: { poster?: boolean } = {}): Uint8Array {
  const model = enc(MODEL_3D_PAYLOAD);
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    len += b.length;
  };
  const text = (t: string) => push(enc(t));
  const mark = () => offsets.push(len);

  // A poster is an /AP the viewer shows in place of the model. §H10.1 says we
  // render it; a fixture without one exercises the "no poster" branch.
  const poster = opts.poster !== false;
  const apStream = enc("0 0 1 rg 0 0 200 150 re f\n");

  text("%PDF-1.6\n");
  mark(); text("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  mark(); text("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  mark();
  text(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] " +
      "/Contents 4 0 R /Annots [5 0 R] >>\nendobj\n",
  );
  mark();
  text("4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n");
  mark();
  text(
    "5 0 obj\n<< /Type /Annot /Subtype /3D /Rect [50 100 250 250] /F 4 " +
      "/NM (model-1) /3DD 6 0 R" +
      (poster ? " /AP << /N 7 0 R >>" : "") +
      " /3DV << /Type /3DView /XN (Default) >> >>\nendobj\n",
  );
  mark();
  text(`6 0 obj\n<< /Type /3D /Subtype /U3D /Length ${model.length} >>\nstream\n`);
  push(model);
  text("\nendstream\nendobj\n");
  if (poster) {
    mark();
    text(
      `7 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 200 150] /Length ${apStream.length} >>\nstream\n`,
    );
    push(apStream);
    text("\nendstream\nendobj\n");
  }

  const xref = len;
  const count = offsets.length + 1;
  text(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (const off of offsets) text(`${String(off).padStart(10, "0")} 00000 n \n`);
  text(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return cat(...chunks);
}
