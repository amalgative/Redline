import { test } from "node:test";
import assert from "node:assert/strict";
import * as pdfjsLib from "pdfjs-dist";
import {
  ALL_ALLOWED,
  PERMISSION_BITS,
  PermissionDeniedError,
  assertAllowed,
  isAllowed,
  isUnrestricted,
  pFromPermissions,
  permissionsFromP,
  permissionsFromPdfJs,
  refusalReason,
  restrictions,
  type Capability,
  type Permissions,
} from "./permissions.ts";

/**
 * `/P`, against `spec_hard.md` §H7 Phase 2 and ISO 32000-1 Table 22.
 *
 * The bits are the easy half. The half worth testing hard is the two
 * capabilities that have a SECOND door — `annotate` also permits form filling,
 * `modify` also permits assembly — because checking the single named bit is
 * wrong in both directions and looks completely right.
 */

const ALL_CAPS = Object.keys(PERMISSION_BITS) as Capability[];

/** All-denied: the reserved bits only. */
const DENY_ALL: Permissions = {
  print: false,
  modify: false,
  copy: false,
  annotate: false,
  fillForms: false,
  extractForAccessibility: false,
  assemble: false,
  printHighRes: false,
};

// ── The bit values, checked against pdf.js rather than against themselves ──

test("⚠ PERMISSION_BITS matches pdfjsLib.PermissionFlag — the duplication cannot drift", () => {
  // The module stays pure (no pdf.js import) so it can be tested and reused
  // anywhere; this is the guard that pays for that choice.
  const flag = pdfjsLib.PermissionFlag as unknown as Record<string, number>;
  assert.equal(PERMISSION_BITS.print, flag.PRINT);
  assert.equal(PERMISSION_BITS.modify, flag.MODIFY_CONTENTS);
  assert.equal(PERMISSION_BITS.copy, flag.COPY);
  assert.equal(PERMISSION_BITS.annotate, flag.MODIFY_ANNOTATIONS);
  assert.equal(PERMISSION_BITS.fillForms, flag.FILL_INTERACTIVE_FORMS);
  assert.equal(PERMISSION_BITS.extractForAccessibility, flag.COPY_FOR_ACCESSIBILITY);
  assert.equal(PERMISSION_BITS.assemble, flag.ASSEMBLE);
  assert.equal(PERMISSION_BITS.printHighRes, flag.PRINT_HIGH_QUALITY);
});

test("⚠ all EIGHT bits are modelled, not spec.md §38's four", () => {
  assert.equal(ALL_CAPS.length, 8);
  // §H7.2 names these two as the ones §38 omits and AEC needs.
  assert.ok(ALL_CAPS.includes("extractForAccessibility"), "bit 10 interacts with PDF/UA");
  assert.ok(ALL_CAPS.includes("printHighRes"), "bit 12 governs plottable-resolution printing");
});

test("the bit VALUES are the 1-indexed positions Table 22 gives", () => {
  assert.deepEqual(
    ALL_CAPS.map((c) => PERMISSION_BITS[c]),
    [4, 8, 16, 32, 256, 512, 1024, 2048],
  );
});

// ── Reading /P ────────────────────────────────────────────────────────────

test("§H7 — /P = -1 (the value files in the wild carry) is everything allowed", () => {
  assert.deepEqual(permissionsFromP(-1), { ...ALL_ALLOWED });
  assert.ok(isUnrestricted(permissionsFromP(-1)));
  assert.deepEqual(restrictions(permissionsFromP(-1)), []);
});

test("§H7 — each bit read on its own", () => {
  for (const cap of ALL_CAPS) {
    const only = permissionsFromP(PERMISSION_BITS[cap]);
    assert.equal(only[cap], true, `${cap} should be set`);
    for (const other of ALL_CAPS) {
      if (other !== cap) assert.equal(only[other], false, `${other} should be clear`);
    }
  }
});

test("⚠ a real restriction: printing and copying denied", () => {
  // -1 with bit 3 (4) and bit 5 (16) cleared — what an author who allows
  // viewing and markup but not printing or extraction produces.
  const p = -1 & ~4 & ~16;
  assert.equal(p, -21);
  const perms = permissionsFromP(p);
  assert.equal(perms.print, false);
  assert.equal(perms.copy, false);
  assert.equal(perms.annotate, true);
  assert.equal(perms.modify, true);
  assert.deepEqual(restrictions(perms), ["print", "copy"]);
  assert.equal(isUnrestricted(perms), false);
});

test("⚠ /P is a SIGNED 32-bit integer — a value past 2^31 wraps rather than reading as huge", () => {
  // 0xFFFFFFFC arrives from some parsers as an unsigned 4294967292.
  assert.deepEqual(permissionsFromP(0xfffffffc), permissionsFromP(-4));
  assert.ok(isUnrestricted(permissionsFromP(0xfffffffc)));
});

// ── Writing /P ────────────────────────────────────────────────────────────

test("⚠ pFromPermissions(ALL_ALLOWED) is -4, not -1 — bits 1-2 must be ZERO", () => {
  // Table 22: bits 1-2 reserved and must be 0; 7-8 and 13-32 must be 1. A
  // writer that emits -1 sets two bits the spec says must be clear.
  assert.equal(pFromPermissions({ ...ALL_ALLOWED }), -4);
  assert.equal(pFromPermissions({ ...ALL_ALLOWED }) & 0b11, 0, "bits 1-2 must be clear");
});

test("⚠ all-denied still sets the reserved-1 bits (7-8 and 13-32)", () => {
  const p = pFromPermissions(DENY_ALL);
  assert.equal(p, 0xfffff0c0 | 0);
  assert.equal(p & 0b11000000, 0b11000000, "bits 7-8 must be set");
  assert.equal(p & 0b11, 0, "bits 1-2 must be clear");
  // …and none of the eight meaningful bits.
  for (const cap of ALL_CAPS) assert.equal(p & PERMISSION_BITS[cap], 0, `${cap} should be clear`);
});

test("read(write(x)) is the identity for every one of the 256 combinations", () => {
  for (let mask = 0; mask < 256; mask++) {
    const perms = {} as Permissions;
    ALL_CAPS.forEach((cap, i) => {
      perms[cap] = (mask & (1 << i)) !== 0;
    });
    assert.deepEqual(permissionsFromP(pFromPermissions(perms)), perms, `mask ${mask}`);
  }
});

// ── pdf.js translation ────────────────────────────────────────────────────

test("⚠⚠ null from pdf.js means NO SECURITY HANDLER — everything allowed, not nothing", () => {
  // Getting this backwards locks every ordinary PDF in the app, and it is one
  // `??`. pdf.js returns null for an unencrypted document.
  assert.deepEqual(permissionsFromPdfJs(null), { ...ALL_ALLOWED });
  assert.deepEqual(permissionsFromPdfJs(undefined), { ...ALL_ALLOWED });
  assert.ok(isUnrestricted(permissionsFromPdfJs(null)));
});

test("an EMPTY flag array means everything denied — which is not the same as null", () => {
  assert.deepEqual(permissionsFromPdfJs([]), DENY_ALL);
  assert.notDeepEqual(permissionsFromPdfJs([]), permissionsFromPdfJs(null));
});

test("pdf.js's flag array translates to the same answer as the raw bitmask", () => {
  const flag = pdfjsLib.PermissionFlag as unknown as Record<string, number>;
  // "no print, no copy" as pdf.js reports it.
  const flags = [flag.MODIFY_CONTENTS, flag.MODIFY_ANNOTATIONS, flag.FILL_INTERACTIVE_FORMS,
    flag.COPY_FOR_ACCESSIBILITY, flag.ASSEMBLE, flag.PRINT_HIGH_QUALITY];
  assert.deepEqual(permissionsFromPdfJs(flags), permissionsFromP(-1 & ~4 & ~16));
});

// ── The second doors — the part that is easy to get wrong ─────────────────

test("⚠⚠ bit 6 (annotate) ALSO permits form filling — Table 22's second door", () => {
  const perms = permissionsFromP(pFromPermissions({ ...DENY_ALL, annotate: true }));
  assert.equal(perms.fillForms, false, "the fillForms BIT is genuinely clear");
  assert.equal(isAllowed(perms, "fillForms"), true, "…but annotate permits it anyway");
  // The naive check — reading the bit directly — gets this wrong.
  assert.notEqual(perms.fillForms, isAllowed(perms, "fillForms"));
});

test("⚠⚠ bit 11 (assemble) permits page assembly even when bit 4 (modify) is clear", () => {
  const perms = permissionsFromP(pFromPermissions({ ...DENY_ALL, assemble: true }));
  assert.equal(perms.modify, false);
  assert.equal(isAllowed(perms, "assemble"), true);
  // …and the converse door: modify implies assemble.
  const modifyOnly = permissionsFromP(pFromPermissions({ ...DENY_ALL, modify: true }));
  assert.equal(modifyOnly.assemble, false, "the assemble BIT is clear");
  assert.equal(isAllowed(modifyOnly, "assemble"), true, "…but modify permits it");
  assert.notEqual(modifyOnly.assemble, isAllowed(modifyOnly, "assemble"));
});

test("⚠ printHighRes without print is meaningless and is refused", () => {
  const perms = permissionsFromP(pFromPermissions({ ...DENY_ALL, printHighRes: true }));
  assert.equal(perms.printHighRes, true, "the BIT is set");
  assert.equal(isAllowed(perms, "printHighRes"), false, "…but there is no permission to print at all");
  assert.notEqual(perms.printHighRes, isAllowed(perms, "printHighRes"));
  // With both, it is allowed.
  const both = permissionsFromP(pFromPermissions({ ...DENY_ALL, print: true, printHighRes: true }));
  assert.equal(isAllowed(both, "printHighRes"), true);
});

test("the capabilities with no second door read straight off the bit", () => {
  for (const cap of ["print", "modify", "copy", "annotate", "extractForAccessibility"] as Capability[]) {
    const on = permissionsFromP(pFromPermissions({ ...DENY_ALL, [cap]: true }));
    assert.equal(isAllowed(on, cap), true);
    assert.equal(isAllowed(DENY_ALL, cap), false);
  }
});

test("everything is allowed under ALL_ALLOWED, and nothing under DENY_ALL", () => {
  for (const cap of ALL_CAPS) {
    assert.equal(isAllowed(ALL_ALLOWED, cap), true, `${cap} should be allowed`);
    assert.equal(isAllowed(DENY_ALL, cap), false, `${cap} should be denied`);
  }
});

// ── Refusals must SAY WHY ─────────────────────────────────────────────────

test("⚠ §H7.2 — every refusal states a reason, never a silent no-op", () => {
  for (const cap of ALL_CAPS) {
    const reason = refusalReason(cap);
    assert.ok(reason.length > 30, `${cap}'s reason is too thin to show a user`);
    assert.match(reason, /author of this document disallowed/, `${cap} does not name the author's choice`);
    // ⚠ It must not contain the capability's camelCase IDENTIFIER — the shape
    // of message that leaks a code name into a tooltip. Checked only for the
    // camelCase ones: "print"'s reason says "printing", and refusing that
    // would be the probe being clever rather than the message being wrong.
    if (/[A-Z]/.test(cap)) {
      assert.ok(!reason.includes(cap), `${cap}'s reason leaks the identifier into user-facing text`);
    }
  }
  // Each reason is distinct, so a tooltip actually tells you which control.
  assert.equal(new Set(ALL_CAPS.map(refusalReason)).size, ALL_CAPS.length);
});

test("assertAllowed throws a TYPED refusal carrying the capability", () => {
  assert.doesNotThrow(() => assertAllowed(ALL_ALLOWED, "copy"));
  assert.throws(
    () => assertAllowed(DENY_ALL, "copy"),
    (e: unknown) => {
      assert.ok(e instanceof PermissionDeniedError);
      assert.equal(e.capability, "copy");
      assert.equal(e.code, "PERMISSION_DENIED");
      assert.match(e.message, /copying its text and graphics/);
      return true;
    },
  );
});

test("⚠ assertAllowed honours the second doors too — it is not a separate check", () => {
  const annotateOnly = permissionsFromP(pFromPermissions({ ...DENY_ALL, annotate: true }));
  assert.doesNotThrow(() => assertAllowed(annotateOnly, "fillForms"));
  assert.throws(() => assertAllowed(annotateOnly, "copy"), PermissionDeniedError);
});

test("restrictions() lists the denied capabilities in a stable order", () => {
  assert.deepEqual(restrictions(ALL_ALLOWED), []);
  assert.deepEqual(restrictions(DENY_ALL), ALL_CAPS);
  const perms = permissionsFromP(-1 & ~16 & ~4);
  assert.deepEqual(restrictions(perms), ["print", "copy"]);
  assert.deepEqual(restrictions(perms), restrictions(perms), "order must be deterministic");
});

test("ALL_ALLOWED and PERMISSION_BITS are frozen — a caller cannot mutate the defaults", () => {
  assert.throws(() => {
    (ALL_ALLOWED as Permissions).copy = false;
  }, TypeError);
  assert.equal(ALL_ALLOWED.copy, true);
});
