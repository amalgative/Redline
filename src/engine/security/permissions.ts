/**
 * `/P` — the permissions bitmask, and what we do about it.
 * (`spec_hard.md` §H7 Phase 2.)
 *
 * §H7.2: *"Honouring `/P` is a client-side courtesy, not security — but
 * ignoring it is a compliance problem for a document-control tool."* Both
 * halves matter. Nothing here stops a determined user; what it does is stop the
 * app from silently doing something the author asked it not to, and — the part
 * §H7.2 is emphatic about — **say why**: *"Grey the controls with a stated
 * reason ('the author disallowed copying'), never silently no-op."*
 *
 * ⚠ **All EIGHT bits, not the four `spec.md` §38 lists.** §H7.2: bit 10
 * (accessibility extraction) interacts with PDF/UA, and bit 12 governs whether
 * a drawing prints at plottable resolution — "all eight, or the feature
 * under-delivers in exactly the AEC-relevant place."
 *
 * ⚠⚠ **We cannot tell the owner password from the user password, and that is
 * measured, not assumed.** Acrobat grants full permissions when the file is
 * opened with the OWNER password; pdf.js reports the same `/P` flags either
 * way — verified against the R2 fixture, opening it with each password in turn
 * and getting identical output. So permissions are honoured **as written in
 * `/P`**, whichever password opened the file. That is the conservative
 * direction (it never grants more than the author allowed) and it is the
 * behaviour §H7.2 asks for; granting more would need an owner-password check
 * we do not have. Recorded as a deliberate gap rather than a bug.
 */

/** The eight `/P` capabilities (ISO 32000-1 Table 22). */
export interface Permissions {
  /** bit 3 — print (at low resolution if `printHighRes` is false). */
  print: boolean;
  /** bit 4 — modify the document's contents. */
  modify: boolean;
  /** bit 5 — copy or extract text and graphics. */
  copy: boolean;
  /** bit 6 — add or modify annotations, and fill in form fields. */
  annotate: boolean;
  /** bit 9 — fill in form fields, even when `annotate` is false. */
  fillForms: boolean;
  /** bit 10 — extract for accessibility. ⚠ Deprecated in PDF 2.0, where it is
   *  always allowed; still honoured here because R2–R4 files rely on it. */
  extractForAccessibility: boolean;
  /** bit 11 — assemble (insert/rotate/delete pages, bookmarks), even when
   *  `modify` is false. */
  assemble: boolean;
  /** bit 12 — print at full resolution. With `print` true and this false, a
   *  drawing prints degraded — the AEC-relevant one. */
  printHighRes: boolean;
}

/** A capability that can be refused. */
export type Capability = keyof Permissions;

/**
 * Bit VALUES, 1-indexed bit `n` = `1 << (n - 1)`.
 *
 * ⚠ These match `pdfjsLib.PermissionFlag` exactly (verified: `PRINT` 4,
 * `MODIFY_CONTENTS` 8, `COPY` 16, `MODIFY_ANNOTATIONS` 32,
 * `FILL_INTERACTIVE_FORMS` 256, `COPY_FOR_ACCESSIBILITY` 512, `ASSEMBLE` 1024,
 * `PRINT_HIGH_QUALITY` 2048). They are written out rather than imported so this
 * module stays pure and testable without pdf.js — and a test asserts the two
 * agree, so the duplication cannot drift silently.
 */
export const PERMISSION_BITS: Readonly<Record<Capability, number>> = Object.freeze({
  print: 1 << 2, // bit 3  = 4
  modify: 1 << 3, // bit 4  = 8
  copy: 1 << 4, // bit 5  = 16
  annotate: 1 << 5, // bit 6  = 32
  fillForms: 1 << 8, // bit 9  = 256
  extractForAccessibility: 1 << 9, // bit 10 = 512
  assemble: 1 << 10, // bit 11 = 1024
  printHighRes: 1 << 11, // bit 12 = 2048
});

/**
 * The reserved bits, per Table 22: bits 1–2 must be **0**, bits 7–8 and 13–32
 * must be **1**.
 *
 * ⚠ This is why `pFromPermissions(ALL_ALLOWED)` is `-4` and not `-1`. Files in
 * the wild very often carry `-1` (bits 1–2 wrongly set) and it means the same
 * thing, so `permissionsFromP` reads only the eight bits it cares about and
 * accepts either.
 */
// ⚠ The `| 0` here and the one in `pFromPermissions` are LOAD-BEARING AS A
// PAIR and neither is individually. Dropping either alone changes nothing —
// JS bitwise operators ToInt32 both operands, so the other one still forces
// the result negative — and a mutation run therefore reports each as dead
// code. Dropping BOTH makes `pFromPermissions(DENY_ALL)` return the positive
// 4294963392 instead of -3904, which is not a legal signed `/P`. Recorded
// because "the mutant survived, so delete the line" is wrong exactly here.
const RESERVED_ONE = 0xfffff0c0 | 0; // bits 7,8 and 13..32

/** Everything permitted — what an unencrypted document gets. */
export const ALL_ALLOWED: Readonly<Permissions> = Object.freeze({
  print: true,
  modify: true,
  copy: true,
  annotate: true,
  fillForms: true,
  extractForAccessibility: true,
  assemble: true,
  printHighRes: true,
});

/** Read a `/P` bitmask. Bits outside the eight are ignored. */
export function permissionsFromP(p: number): Permissions {
  // ⚠ No `p | 0` here, unlike the pair above: `&` ToInt32s its operands
  // anyway, so an unsigned 4294967292 read from a parser gives the same eight
  // answers as -4. Adding the cast changes no output and fails no test —
  // measured, not assumed.
  const bits = p;
  const out = {} as Permissions;
  for (const cap of Object.keys(PERMISSION_BITS) as Capability[]) {
    out[cap] = (bits & PERMISSION_BITS[cap]) !== 0;
  }
  return out;
}

/** The `/P` value for a set of permissions, with the reserved bits correct. */
export function pFromPermissions(perms: Permissions): number {
  let bits = RESERVED_ONE;
  for (const cap of Object.keys(PERMISSION_BITS) as Capability[]) {
    if (perms[cap]) bits |= PERMISSION_BITS[cap];
  }
  return bits | 0;
}

/**
 * Translate pdf.js's `getPermissions()` result.
 *
 * ⚠ **`null` means "no security handler", i.e. everything allowed** — NOT
 * "nothing allowed". Getting that backwards would lock every ordinary PDF in
 * the app, and it is a single `??`.
 */
export function permissionsFromPdfJs(flags: readonly number[] | null | undefined): Permissions {
  if (!flags) return { ...ALL_ALLOWED };
  const mask = flags.reduce((n, f) => n | f, 0);
  return permissionsFromP(mask | RESERVED_ONE);
}

/** True when every capability is permitted. */
export function isUnrestricted(perms: Permissions): boolean {
  return (Object.keys(PERMISSION_BITS) as Capability[]).every((c) => perms[c]);
}

/** The capabilities the author disallowed, in a stable order. */
export function restrictions(perms: Permissions): Capability[] {
  return (Object.keys(PERMISSION_BITS) as Capability[]).filter((c) => !perms[c]);
}

/**
 * Whether `cap` is permitted.
 *
 * ⚠ **Two capabilities have a second door, and missing them is the classic
 * misreading of Table 22.** Bit 6 (`annotate`) permits filling in form fields
 * *as well as* annotating, and bit 11 (`assemble`) permits page assembly even
 * when bit 4 (`modify`) is clear. So a document with `modify` denied and
 * `assemble` allowed may still be re-ordered, and one with `fillForms` denied
 * but `annotate` allowed may still be filled in. Checking the single bit is
 * wrong in both directions.
 */
export function isAllowed(perms: Permissions, cap: Capability): boolean {
  switch (cap) {
    case "fillForms":
      return perms.fillForms || perms.annotate;
    case "assemble":
      return perms.assemble || perms.modify;
    case "printHighRes":
      // Full-resolution printing is meaningless without permission to print.
      return perms.print && perms.printHighRes;
    default:
      return perms[cap];
  }
}

/** Human phrasing for each capability, for the refusal message. */
const PHRASE: Readonly<Record<Capability, string>> = Object.freeze({
  print: "printing",
  modify: "changing its contents",
  copy: "copying its text and graphics",
  annotate: "adding or changing markups",
  fillForms: "filling in its form fields",
  extractForAccessibility: "extracting its content for accessibility",
  assemble: "inserting, rotating, deleting or reordering pages",
  printHighRes: "printing at full resolution",
});

/**
 * The reason to show when a control is disabled.
 *
 * §H7.2: a stated reason, *"never silently no-op"*. This is the string a greyed
 * control's tooltip carries and the message a refused action returns, so the
 * two can never drift into telling the user different stories.
 */
export function refusalReason(cap: Capability): string {
  return `The author of this document disallowed ${PHRASE[cap]}. Its permissions are set in the PDF itself; opening it with the owner password in another application would let you change them.`;
}

/** Throw {@link refusalReason} unless `cap` is permitted. */
export function assertAllowed(perms: Permissions, cap: Capability): void {
  if (!isAllowed(perms, cap)) throw new PermissionDeniedError(cap);
}

/** Typed refusal, so a caller can tell "not allowed" from "went wrong". */
export class PermissionDeniedError extends Error {
  readonly code = "PERMISSION_DENIED";
  constructor(readonly capability: Capability) {
    super(refusalReason(capability));
    this.name = "PermissionDeniedError";
  }
}
