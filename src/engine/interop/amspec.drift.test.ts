/**
 * Cross-repo drift guard for the `.amspec` / `SpecManifest` wire contracts
 * shared between Amalgative Draft (`src/bim/io/amspec.ts`) and Amalgative Redline
 * (`src/engine/interop/amspec.ts`).
 *
 * Skips cleanly when `../Amalgative Draft` is absent (e.g. standalone public CI).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AMSPEC_FORMAT,
  AMSPEC_MANIFEST_FORMAT,
  AMSPEC_SCHEMA_VERSION,
  SPEC_AUTHORING_MODES,
  SPEC_CLASSIFICATIONS,
  SPEC_ITEM_STATUSES,
} from "./amspec";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DRAFT_AMSPEC = join(ROOT, "..", "Amalgative Draft", "src", "bim", "io", "amspec.ts");
const RECORD_AMSPEC = join(ROOT, "..", "Amalgative Record", "src", "ipc", "amspec.ts");
const SEQ_AMSPEC = join(ROOT, "..", "Amalgative Sequence", "src", "io", "import", "amspec.ts");
const REDLINE_AMSPEC = join(ROOT, "src", "engine", "interop", "amspec.ts");

function extractStringArrayConst(src: string, name: string): string[] {
  const re = new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`);
  const match = src.match(re);
  assert.ok(match, `Missing ${name} array constant`);
  return [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

function extractInterfaceFields(src: string, name: string): string[] {
  const startRe = new RegExp(`export interface ${name}\\s*\\{`);
  const match = startRe.exec(src);
  assert.ok(match, `Missing interface ${name}`);
  let depth = 1;
  let i = match.index + match[0].length;
  const bodyStart = i;
  while (i < src.length && depth > 0) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    i++;
  }
  const body = src.slice(bodyStart, i - 1);
  const fields: string[] = [];
  let nested = 0;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("*")) continue;
    if (nested === 0) {
      const f = line.match(/^(?:readonly\s+)?([a-zA-Z0-9_]+)\??:/);
      if (f) fields.push(f[1]!);
    }
    for (const ch of line) {
      if (ch === "{") nested++;
      else if (ch === "}") nested--;
    }
  }
  return fields.sort();
}

test(".amspec and SpecManifest match Amalgative Draft when sibling repo is present", (t) => {
  if (!existsSync(DRAFT_AMSPEC)) {
    t.skip("Sibling Amalgative Draft checkout not present (standalone CI)");
    return;
  }
  const draftSrc = readFileSync(DRAFT_AMSPEC, "utf8");
  const redlineSrc = readFileSync(REDLINE_AMSPEC, "utf8");

  assert.match(draftSrc, new RegExp(`AMSPEC_FORMAT\\s*=\\s*"${AMSPEC_FORMAT}"`));
  assert.match(draftSrc, new RegExp(`AMSPEC_MANIFEST_FORMAT\\s*=\\s*"${AMSPEC_MANIFEST_FORMAT}"`));
  assert.match(draftSrc, new RegExp(`AMSPEC_SCHEMA_VERSION\\s*=\\s*${AMSPEC_SCHEMA_VERSION}\\b`));

  assert.deepEqual([...SPEC_CLASSIFICATIONS], extractStringArrayConst(draftSrc, "SPEC_CLASSIFICATIONS"));
  assert.deepEqual([...SPEC_ITEM_STATUSES], extractStringArrayConst(draftSrc, "SPEC_ITEM_STATUSES"));
  assert.deepEqual([...SPEC_AUTHORING_MODES], extractStringArrayConst(draftSrc, "SPEC_AUTHORING_MODES"));

  for (const iface of ["SpecItemMetadata", "SpecItem", "SpecDocument", "SpecManifest"]) {
    if (draftSrc.includes(`export interface ${iface}`)) {
      assert.deepEqual(
        extractInterfaceFields(redlineSrc, iface),
        extractInterfaceFields(draftSrc, iface),
        `Interface ${iface} drifted from Amalgative Draft`,
      );
    }
  }
});

test(".amspec constants and enums match Amalgative Record when sibling repo is present", (t) => {
  if (!existsSync(RECORD_AMSPEC)) {
    t.skip("Sibling Amalgative Record checkout not present (standalone CI)");
    return;
  }
  const recordSrc = readFileSync(RECORD_AMSPEC, "utf8");
  assert.match(recordSrc, new RegExp(`AMSPEC_FORMAT\\s*=\\s*"${AMSPEC_FORMAT}"`));
  assert.match(recordSrc, new RegExp(`AMSPEC_MANIFEST_FORMAT\\s*=\\s*"${AMSPEC_MANIFEST_FORMAT}"`));
  assert.match(recordSrc, new RegExp(`AMSPEC_SCHEMA_VERSION\\s*=\\s*${AMSPEC_SCHEMA_VERSION}\\b`));
  assert.deepEqual([...SPEC_CLASSIFICATIONS], extractStringArrayConst(recordSrc, "SPEC_CLASSIFICATIONS"));
  assert.deepEqual([...SPEC_ITEM_STATUSES], extractStringArrayConst(recordSrc, "SPEC_ITEM_STATUSES"));
  assert.deepEqual([...SPEC_AUTHORING_MODES], extractStringArrayConst(recordSrc, "SPEC_AUTHORING_MODES"));
  for (const iface of ["SpecItem", "SpecDocument", "SpecManifest"]) {
    if (recordSrc.includes(`export interface ${iface}`)) {
      assert.deepEqual(
        extractInterfaceFields(readFileSync(REDLINE_AMSPEC, "utf8"), iface),
        extractInterfaceFields(recordSrc, iface),
        `Interface ${iface} drifted from Amalgative Record`,
      );
    }
  }
});

test(".amspec constants and enums match Amalgative Sequence when sibling repo is present", (t) => {
  if (!existsSync(SEQ_AMSPEC)) {
    t.skip("Sibling Amalgative Sequence checkout not present (standalone CI)");
    return;
  }
  const seqSrc = readFileSync(SEQ_AMSPEC, "utf8");
  assert.match(seqSrc, new RegExp(`AMSPEC_FORMAT\\s*=\\s*"${AMSPEC_FORMAT}"`));
  assert.match(seqSrc, new RegExp(`AMSPEC_MANIFEST_FORMAT\\s*=\\s*"${AMSPEC_MANIFEST_FORMAT}"`));
  assert.match(seqSrc, new RegExp(`AMSPEC_SCHEMA_VERSION\\s*=\\s*${AMSPEC_SCHEMA_VERSION}\\b`));
  assert.deepEqual([...SPEC_CLASSIFICATIONS], extractStringArrayConst(seqSrc, "SPEC_CLASSIFICATIONS"));
  assert.deepEqual([...SPEC_ITEM_STATUSES], extractStringArrayConst(seqSrc, "SPEC_ITEM_STATUSES"));
  assert.deepEqual([...SPEC_AUTHORING_MODES], extractStringArrayConst(seqSrc, "SPEC_AUTHORING_MODES"));
});
