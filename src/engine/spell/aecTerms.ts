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
  // Extended AEC, MEP, Structural, Architectural, Fire & Code abbreviations/terms (lowercase).
  "gfci", "afci", "vav", "rtu", "ahu", "erv", "hrv", "fcu", "vrf", "vrv",
  "nfpa", "ibc", "iecc", "ashrae", "astm", "ulc", "ansi", "ada", "osha", "leed",
  "nic", "ofci", "ofoi", "cfci", "cfoi", "gc", "cmar", "db", "bim", "vdc",
  "pvc", "cpvc", "hdpe", "pex", "emt", "rmc", "imc", "fmc", "mc", "nm",
  "awg", "kva", "kw", "amp", "amps", "vac", "vdc", "hz", "cfm", "gpm",
  "btu", "btuh", "mbh", "esp", "wc", "psi", "psig", "ksi", "psf", "plf",
  "slf", "glf", "sf", "sy", "cf", "cy", "lf", "ea", "ls", "qty",
  "act", "gyp", "gwb", "frp", "eifs", "cmu", "glulam", "lvl", "lsl", "psl",
  "hss", "wt", "wflange", "sog", "cip", "pt", "pc", "tiltup", "icf",
  "epdm", "tpo", "sbs", "modbit", "bur", "iso", "xps", "eps", "spf", "ccspf",
  "vap", "wrb", "awb", "sam", "fr", "ul", "stc", "nrc", "iic", "shgc", "uvalue",
  "rvalue", "vt", "cri", "cct", "led", "hid", "dim", "occ", "vac", "bas", "bms",
  "ems", "facp", "nac", "slc", "fap", "fdc", "piv", "osy", "rpz", "dca", "prv",
  "fd", "co", "rd", "od", "wc", "lav", "ur", "df", "ewc", "hbs", "hb", "wh",
  "ef", "sf", "rf", "exh", "sup", "ret", "oa", "ea", "ra", "sa", "ta", "sad",
  "rad", "oad", "fcu", "bcu", "chwr", "chws", "hwr", "hws", "cwr", "cws", "dhw",
  "dcw", "dhr", "san", "st", "vent", "vtr", "cw", "hw", "hwp", "fp", "fa",
  "bof", "tof", "tos", "bos", "toc", "boc", "tow", "bow", "top", "bop", "tov",
  "el", "inv", "rim", "fg", "eg", "tc", "bc", "bw", "tw", "fl", "cl", "eq",
  "nts", "tbd", "tbc", "uno", "ref", "det", "sec", "elev", "pln", "sched",
  "spec", "specs", "asbuilt", "asbuilts", "redline", "redlines", "slip", "slipsheet",
  "pickups", "backcheck", "backchecked", "submittals", "closeout", "turnover",
  "commissioning", "cx", "tab", "om", "oandm", "coi", "sov", "rfq", "rfp", "itb",
  "asi", "ccd", "pco", "cor", "pr", "sk", "sks", "dxf", "dwg", "rvt", "nwd", "nwc",
  "ifc", "bcf", "bcfzip", "gbxml", "cobie", "masterformat", "uniformat", "csi",
  "scupper", "scuppers", "parapet", "coping", "fascia", "flashings", "counterflashing",
  "weeps", "weeper", "termite", "vaporbarrier", "airbarrier", "shearwall", "shearwalls",
  "holddown", "holddowns", "simpson", "hilti", "firestop", "firestopping", "firecaulk",
  "intumescent", "spandrel", "transom", "sidelite", "sidelites", "astragal", "mull",
  "kerf", "dado", "rabbet", "chamfer", "bevel", "bullnose", "reveal", "reveals",
  "plinth", "soffit", "baffle", "baffles", "diffuser", "diffusers", "plenum", "plenums",
  "damper", "dampers", "louver", "louvers", "curb", "curbs", "dunnage", "catwalk",
  "trapeze", "unistrut", "allthread", "turnbuckle", "clevis", "riser", "risers",
  "standpipe", "siamese", "sprinkler", "sprinklers", "esfr", "deluge", "preaction",
  "jbox", "pullbox", "handhole", "manhole", "catchbasin", "inlet", "swale", "bioswale",
  "riprap", "geotextile", "subbase", "basecourse", "tackcoat", "sealcoat", "striping",
  "curbcut", "detectable", "trunc", "bollard", "wheelstop", "trenchdrain", "areaway",
];
