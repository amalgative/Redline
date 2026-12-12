/**
 * **PDF date strings — one formatter, one parser, for the whole engine.**
 *
 * ⚠⚠ **THIS MODULE EXISTS BECAUSE THE PARSER WAS WRITTEN THREE TIMES AND TWO
 * COPIES WERE WRONG.** `sign/signatures.ts` handled the UTC offset, with a
 * comment naming the hazard; `import/pdfAnnotImport.ts` and `export/xfdf.ts`
 * matched only through the seconds and handed the result to `Date.UTC`.
 *
 * Every date Revu writes carries an offset — measured 2026-08-20, **150 of 150**
 * annotation dates in `BB_test.pdf`, 8 of 8 in `BB_replies.pdf`, 168 in
 * `BB_tools.pdf`, not one of them bare UTC — so **every imported markup and
 * every imported reply was seven hours early**, on the whole fixture store and
 * on every Revu file opened from a zone that is not UT.
 *
 * ⚠ The handover carried this for three sessions as *"`pdfDate` is duplicated in
 * `export/pdfAnnots.ts` and `export/xfdf.ts`"* — a cosmetic note about the two
 * WRITERS, which are byte-identical and harmless. The three parsers were in a
 * different shape and no search for the named duplicate would reach them.
 * `import/annotDateOffset.test.ts` measures the defect and pins the count of
 * definitions at two.
 */

/**
 * `D:YYYYMMDDHHmmSSZ` — always UT, always explicit.
 *
 * ⚠ We write `Z` rather than a local offset. That is not a guess about what a
 * reader wants: `BB_replies_ours.pdf` is our own export taken into Revu 20 and
 * saved back, and Revu preserved all four of our `Z` dates unchanged while
 * writing its own reply with `-07'00'`. Both forms are §7.9.4 legal; ours is the
 * one that cannot be misread.
 */
export function formatPdfDate(ms: number): string {
  const d = new Date(ms);
  const p = (v: number, w = 2) => String(v).padStart(w, "0");
  return (
    `D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}

/**
 * `D:YYYYMMDDHHmmSSOHH'mm'` → epoch ms, or `undefined`.
 *
 * ⚠ Parsed by hand rather than handed to `new Date(...)`, which reads
 * `D:20250521145333-07'00'` as `Invalid Date` and would silently drop every
 * signing time in the FHES set.
 *
 * ⚠ Every field after the year is optional, because §7.9.4 says so and real
 * files use it — `D:2025` is a legal January 1st.
 *
 * ⚠ **A PDF offset is the signer's zone relative to UT, so UT is the other
 * way**: `-07'00'` means the clock reading is seven hours behind UT, and UT is
 * the reading PLUS seven. Getting that backwards is a fourteen-hour error that
 * still looks like a plausible date.
 */
export function parsePdfDate(s: string | null | undefined): number | undefined {
  if (!s) return undefined;
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([+-Z])(\d{2})'?(\d{2})?)?/.exec(s.trim());
  if (!m) return undefined;
  const [, y, mo, d, h, mi, se, sign, oh, om] = m;
  let t = Date.UTC(+y, mo ? +mo - 1 : 0, d ? +d : 1, h ? +h : 0, mi ? +mi : 0, se ? +se : 0);
  if (sign && sign !== "Z") {
    const offset = ((oh ? +oh : 0) * 60 + (om ? +om : 0)) * 60_000;
    t += sign === "+" ? -offset : offset;
  }
  return Number.isFinite(t) ? t : undefined;
}
