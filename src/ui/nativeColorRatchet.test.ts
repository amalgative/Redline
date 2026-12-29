import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// Only 1 intentional native <input type="color"> remains outside common/ColorField.tsx:
// - panels/PalettesPanel.tsx (+ swatch button that appends an OS-picked color to a palette)
const CEILING = 1;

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
      !full.endsWith(join("common", "ColorField.tsx"))
    ) {
      out.push(full);
    }
  }
  return out;
}

test('native <input type="color"> count in src/ui/ does not creep above floor (1)', () => {
  const files = collectSourceFiles(HERE);
  assert.ok(files.length > 50, `expected >50 UI source files, got ${files.length}`);
  const hits: { file: string; count: number }[] = [];
  let total = 0;
  for (const file of files) {
    const stripped = stripComments(readFileSync(file, "utf8"));
    const matches = stripped.match(/type\s*=\s*["']color["']/g);
    if (matches && matches.length > 0) {
      hits.push({ file: relative(HERE, file), count: matches.length });
      total += matches.length;
    }
  }
  assert.ok(total > 0, 'scan must see the intentional native <input type="color"> (non-vacuous)');
  assert.ok(
    total <= CEILING,
    `native <input type="color"> count grew to ${total} (ceiling ${CEILING}); use src/ui/common/ColorField.tsx instead:\n` +
      hits.map((h) => `  ${h.file}: ${h.count}`).join("\n"),
  );
});
