import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// Only 3 intentional native <select> elements remain:
// - viewport/FormFieldEditor.tsx (2: <select multiple> + inline AcroForm PDF widget)
// - settings/ShortcutsSettings.tsx (1: <optgroup>-grouped tool selector)
const CEILING = 3;

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx)$/.test(entry.name) &&
      !full.endsWith(join("common", "Select.tsx"))
    ) {
      out.push(full);
    }
  }
  return out;
}

test("native <select> count in src/ui/ does not creep above Wave 1 ceiling", () => {
  const files = collectSourceFiles(HERE);
  assert.ok(files.length > 50, `expected >50 UI source files, got ${files.length}`);
  const hits: { file: string; count: number }[] = [];
  let total = 0;
  for (const file of files) {
    const stripped = stripComments(readFileSync(file, "utf8"));
    const matches = stripped.match(/<select\b/g);
    if (matches && matches.length > 0) {
      hits.push({ file: relative(HERE, file), count: matches.length });
      total += matches.length;
    }
  }
  assert.ok(total > 0, "scan must see remaining native <select> elements (non-vacuous)");
  assert.ok(
    total <= CEILING,
    `native <select> count grew to ${total} (ceiling ${CEILING}); use src/ui/common/Select.tsx instead:\n` +
      hits.map((h) => `  ${h.file}: ${h.count}`).join("\n"),
  );
});
