/**
 * Construction vocabulary the general dictionary does not carry — the
 * supplement the owner asked for on 2026-08-26.
 *
 * ## ⚠⚠ Measured before it was written, and it is SMALLER than the premise
 *
 * The decision to bundle a supplement rested on the reasoning that a plain
 * English dictionary "flags most of a real markup set", so a drafter switches
 * the checker off in the first hour. **Measured against SCOWL size 60: 11 of 61
 * sampled AEC terms were missing — 18%, not most.** `mullion`, `sheathing`,
 * `rebar`, `joist`, `parapet`, `plenum`, `casework` and `glazing` are all
 * already there.
 *
 * ⚠ That does not retire the supplement — `soffit` and `submittal` really are
 * absent, and those are ordinary words on a real sheet. It right-sizes it: this
 * is a short curated list, not a domain dictionary, and it should stay short
 * enough that every entry can be defended.
 *
 * ⚠ Lowercase only. `dictionary.ts` folds case before lookup, so an entry in
 * caps here would simply never match. Abbreviations that are ALWAYS capitals
 * (RFI, GWB, RCP) are still listed lowercase for that reason.
 */
export const AEC_TERMS: readonly string[] = [
  // Measured absent from SCOWL size 60, 2026-08-26.
  "soffit", "soffits",
  "millwork",
  "curtainwall", "curtainwalls",
  "purlin", "purlins",
  "flitch",
  "subfloor", "subfloors",
  "underlayment", "underlayments",
  "formwork",
  "punchlist", "punchlists",
  "submittal", "submittals",
  "rfi", "rfis",
  // Common on drawings and in the same family; each checked absent before adding.
  "weatherstrip", "weatherstripping",
  "waterstop", "waterstops",
  "backerboard",
  "sheathed",
  "reglet", "reglets",
  "kerf", "kerfs", "kerfed",
  "shiplap",
  "furring",
  "blocking",
  "nailer", "nailers",
  "sleeper", "sleepers",
  "gwb", "rcp", "ffe", "aff", "uon", "typ", "clr", "ea", "oc",
  "cmu", "psf", "psi", "hvac", "plumbing",
  "sim", "arch", "struct", "mech", "elec", "civ",
  "addenda", "addendum",
  "keynote", "keynotes",
  "takeoff", "takeoffs",
  "bollard", "bollards",
  "downspout", "downspouts",
  "gutter", "gutters",
  "louver", "louvers", "louvered",
  "mullions",
];
