import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFStream, PDFString } from "pdf-lib";

/**
 * Declarative form-field formatting and standard calculations (§1688).
 *
 * Uses Adobe Acrobat standard `/AA` JavaScript action calls
 * (`AFNumber_Format`, `AFPercent_Format`, `AFDate_FormatEx`,
 * `AFSimple_Calculate`) serialized and parsed deterministically with zero
 * `eval()` or general JS interpreter needed.
 */

export type DateFormatPattern = "yyyy-mm-dd" | "mm/dd/yyyy" | "dd/mm/yyyy";

export type FormFieldFormat =
  | { kind: "none" }
  | { kind: "number"; decimals: number; thousands: boolean; currencySymbol?: string }
  | { kind: "percent"; decimals: number }
  | { kind: "date"; pattern: DateFormatPattern };

export type FormCalcOp = "SUM" | "AVG" | "PRD" | "MIN" | "MAX";

export interface FormFieldCalc {
  op: FormCalcOp;
  sources: string[];
}

export interface FieldActionSpec {
  format?: FormFieldFormat;
  calc?: FormFieldCalc;
  keystrokeJs?: string;
  formatJs?: string;
  validateJs?: string;
  calculateJs?: string;
}

const VALID_CALC_OPS = new Set<FormCalcOp>(["SUM", "AVG", "PRD", "MIN", "MAX"]);
const VALID_DATE_PATTERNS = new Set<DateFormatPattern>(["yyyy-mm-dd", "mm/dd/yyyy", "dd/mm/yyyy"]);

function clampDecimals(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(6, Math.round(n)));
}

/** Serialize a declarative format rule into standard `/AA /F /JS`. */
export function serializeFormatAction(fmt: FormFieldFormat): string | null {
  switch (fmt.kind) {
    case "none":
      return null;
    case "number": {
      const dec = clampDecimals(fmt.decimals);
      const sep = fmt.thousands ? 0 : 1;
      const sym = JSON.stringify(fmt.currencySymbol ?? "");
      return `AFNumber_Format(${dec}, ${sep}, 0, 0, ${sym}, true);`;
    }
    case "percent": {
      const dec = clampDecimals(fmt.decimals);
      return `AFPercent_Format(${dec}, 0);`;
    }
    case "date":
      return `AFDate_FormatEx(${JSON.stringify(fmt.pattern)});`;
  }
}

/** Parse a standard `/AA /F /JS` action into a declarative format, or null. */
export function parseFormatAction(js: string): FormFieldFormat | null {
  const s = js.trim();
  const num = s.match(
    /\bAFNumber_Format\(\s*(\d+)\s*,\s*(\d+)\s*,\s*\d+\s*,\s*\d+\s*,\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*,\s*(?:true|false)\s*\)/,
  );
  if (num) {
    const decimals = clampDecimals(Number(num[1]));
    const sepStyle = Number(num[2]);
    const thousands = sepStyle % 2 === 0;
    const rawSym = num[3] !== undefined ? num[3] : (num[4] ?? "");
    let sym = rawSym;
    if (num[3] !== undefined) {
      try {
        sym = JSON.parse(`"${rawSym}"`) as string;
      } catch {
        sym = rawSym;
      }
    }
    return {
      kind: "number",
      decimals,
      thousands,
      ...(sym ? { currencySymbol: sym } : {}),
    };
  }

  const pct = s.match(/\bAFPercent_Format\(\s*(\d+)\s*,\s*\d+\s*\)/);
  if (pct) {
    return { kind: "percent", decimals: clampDecimals(Number(pct[1])) };
  }

  const dt = s.match(/\bAFDate_FormatEx\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/);
  if (dt) {
    const raw = (dt[1] ?? dt[2] ?? "").toLowerCase() as DateFormatPattern;
    if (VALID_DATE_PATTERNS.has(raw)) {
      return { kind: "date", pattern: raw };
    }
  }
  return null;
}

/** Serialize a declarative calculation rule into standard `/AA /C /JS`. */
export function serializeCalcAction(calc: FormFieldCalc): string | null {
  if (!VALID_CALC_OPS.has(calc.op) || calc.sources.length === 0) return null;
  const list = calc.sources.map((name) => JSON.stringify(name)).join(", ");
  return `AFSimple_Calculate(${JSON.stringify(calc.op)}, new Array(${list}));`;
}

/** Parse a standard `/AA /C /JS` action into a declarative calculation, or null. */
export function parseCalcAction(js: string): FormFieldCalc | null {
  const m = js.match(
    /\bAFSimple_Calculate\(\s*(?:"([A-Z]+)"|'([A-Z]+)')\s*,\s*(?:new\s+Array\s*\(([^)]*)\)|\[([^\]]*)\])\s*\)/,
  );
  if (!m) return null;
  const op = (m[1] ?? m[2] ?? "") as FormCalcOp;
  if (!VALID_CALC_OPS.has(op)) return null;
  const inner = (m[3] ?? m[4] ?? "").trim();
  if (!inner) return { op, sources: [] };
  const sources: string[] = [];
  const tokenRe = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
  let tok: RegExpExecArray | null;
  while ((tok = tokenRe.exec(inner)) !== null) {
    if (tok[1] !== undefined) {
      try {
        sources.push(JSON.parse(`"${tok[1]}"`) as string);
      } catch {
        sources.push(tok[1]);
      }
    } else if (tok[2] !== undefined) {
      sources.push(tok[2].replace(/\\'/g, "'").replace(/\\\\/g, "\\"));
    }
  }
  return { op, sources };
}

/** Parse a user-entered or formatted numeric string (`$1,234.50`, `(45)`, `25%`). */
export function parseNumericValue(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  let isPercent = false;
  if (s.endsWith("%")) {
    isPercent = true;
    s = s.slice(0, -1).trim();
  }
  s = s.replace(/[$€£¥,\s]/g, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  let n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (negative) n = -n;
  if (isPercent) n /= 100;
  return Object.is(n, -0) ? 0 : n;
}

function withCommas(fixed: string, thousands: boolean): string {
  if (!thousands) return fixed;
  const [intPart, fracPart] = fixed.split(".");
  const grouped = intPart!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart !== undefined ? `${grouped}.${fracPart}` : grouped;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseDateParts(raw: string, preferDayFirst: boolean): { y: number; m: number; d: number } | null {
  const s = raw.trim();
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return { y, m, d };
    return null;
  }
  const slash = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const y = Number(slash[3]);
    let m: number;
    let d: number;
    if (a > 12 && b >= 1 && b <= 12) {
      d = a;
      m = b;
    } else if (b > 12 && a >= 1 && a <= 12) {
      m = a;
      d = b;
    } else if (preferDayFirst) {
      d = a;
      m = b;
    } else {
      m = a;
      d = b;
    }
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return { y, m, d };
  }
  return null;
}

/** Format a raw field value according to `fmt`; returns unparseable text untouched. */
export function formatFieldValue(raw: string, fmt: FormFieldFormat): string {
  if (fmt.kind === "none") return raw;
  if (raw.trim() === "") return "";

  if (fmt.kind === "number") {
    const n = parseNumericValue(raw);
    if (n === null) return raw;
    const neg = n < 0;
    const dec = clampDecimals(fmt.decimals);
    const body = withCommas(Math.abs(n).toFixed(dec), fmt.thousands);
    const sym = fmt.currencySymbol ?? "";
    return `${neg ? "-" : ""}${sym}${body}`;
  }

  if (fmt.kind === "percent") {
    const n = parseNumericValue(raw);
    if (n === null) return raw;
    const dec = clampDecimals(fmt.decimals);
    return `${(n * 100).toFixed(dec)}%`;
  }

  if (fmt.kind === "date") {
    const parts = parseDateParts(raw, fmt.pattern === "dd/mm/yyyy");
    if (!parts) return raw;
    const mm = pad2(parts.m);
    const dd = pad2(parts.d);
    const yyyy = String(parts.y);
    if (fmt.pattern === "yyyy-mm-dd") return `${yyyy}-${mm}-${dd}`;
    if (fmt.pattern === "dd/mm/yyyy") return `${dd}/${mm}/${yyyy}`;
    return `${mm}/${dd}/${yyyy}`;
  }

  return raw;
}

function cleanNumberText(n: number): string {
  const fixed = Number(n.toFixed(6));
  return Object.is(fixed, -0) ? "0" : String(fixed);
}

function extractCalcRefs(spec: FieldActionSpec): Set<string> {
  const refs = new Set<string>(spec.calc?.sources ?? []);
  if (spec.calculateJs) {
    const getFieldRe = /\bgetField\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\s*\)/g;
    const afCalcRe = /\bAFSimple_Calculate\(\s*["'][^"']*["']\s*,\s*(?:new\s+Array\(\s*([^)]*)\)|\[([^\]]*)\])/g;
    const argNameRe = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
    let m: RegExpExecArray | null;
    while ((m = getFieldRe.exec(spec.calculateJs)) !== null) {
      const ref = m[1] ?? m[2] ?? "";
      if (ref) refs.add(ref);
    }
    while ((m = afCalcRe.exec(spec.calculateJs)) !== null) {
      const argList = m[1] ?? m[2] ?? "";
      let am: RegExpExecArray | null;
      argNameRe.lastIndex = 0;
      while ((am = argNameRe.exec(argList)) !== null) {
        const ref = am[1] ?? am[2] ?? "";
        if (ref) refs.add(ref);
      }
    }
  }
  return refs;
}

/**
 * Return calculated field names participating in a self-reference or circular
 * dependency cycle (`calc.sources` and `calculateJs` references).
 */
export function detectCalcOrderCycles(specs: ReadonlyMap<string, FieldActionSpec>): string[] {
  const nodeSet = new Set<string>();
  for (const [n, spec] of specs) {
    if (spec.calc?.sources?.length || spec.calculateJs) nodeSet.add(n);
  }
  if (nodeSet.size === 0) return [];

  const depsOf = new Map<string, string[]>();
  const cycleNodes = new Set<string>();
  for (const n of nodeSet) {
    const refs = extractCalcRefs(specs.get(n)!);
    const deps: string[] = [];
    for (const dep of refs) {
      if (dep === n) cycleNodes.add(n);
      else if (nodeSet.has(dep)) deps.push(dep);
    }
    depsOf.set(n, deps);
  }

  // 0 = unvisited, 1 = on current DFS stack, 2 = done
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (n: string) => {
    state.set(n, 1);
    stack.push(n);
    for (const dep of depsOf.get(n) ?? []) {
      const st = state.get(dep) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(dep);
        for (let i = idx; i < stack.length; i++) cycleNodes.add(stack[i]!);
      } else if (st === 0) {
        visit(dep);
      }
    }
    stack.pop();
    state.set(n, 2);
  };
  for (const n of nodeSet) {
    if ((state.get(n) ?? 0) === 0) visit(n);
  }
  return [...cycleNodes];
}

/**
 * Topologically order calculated field names from dependency edges (`calc.sources`
 * and `getField("...")` references in `calculateJs`), honoring `coOrder` and falling
 * back cleanly when cycles exist.
 */
export function orderCalculatedFields(
  specs: ReadonlyMap<string, FieldActionSpec>,
  coOrder: readonly string[] = [],
): string[] {
  const nodes: string[] = [];
  const nodeSet = new Set<string>();
  const addNode = (n: string) => {
    const spec = specs.get(n);
    if (!spec || (!spec.calc?.sources?.length && !spec.calculateJs) || nodeSet.has(n)) return;
    nodeSet.add(n);
    nodes.push(n);
  };
  for (const n of coOrder) addNode(n);
  for (const n of specs.keys()) addNode(n);
  if (nodes.length <= 1) return nodes;

  const depsOf = new Map<string, Set<string>>();
  const dependentsOf = new Map<string, Set<string>>();
  for (const n of nodes) {
    depsOf.set(n, new Set());
    dependentsOf.set(n, new Set());
  }

  for (const n of nodes) {
    const refs = extractCalcRefs(specs.get(n)!);
    for (const dep of refs) {
      if (dep !== n && nodeSet.has(dep)) {
        depsOf.get(n)!.add(dep);
        dependentsOf.get(dep)!.add(n);
      }
    }
  }

  const indeg = new Map<string, number>();
  for (const n of nodes) indeg.set(n, depsOf.get(n)!.size);

  const ordered: string[] = [];
  const visited = new Set<string>();
  const queue = nodes.filter((n) => (indeg.get(n) ?? 0) === 0);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    ordered.push(cur);
    for (const dep of dependentsOf.get(cur) ?? []) {
      const nextDeg = (indeg.get(dep) ?? 1) - 1;
      indeg.set(dep, nextDeg);
      if (nextDeg === 0 && !visited.has(dep)) queue.push(dep);
    }
  }

  for (const n of nodes) {
    if (!visited.has(n)) ordered.push(n);
  }
  return ordered;
}

/**
 * Compute updated field values for all calculated fields in `specs` given the
 * current field values map. Evaluates in topological order up to 8 passes so
 * dependent totals settle and cyclic references terminate safely.
 */
export function evaluateCalculations(
  values: Readonly<Record<string, string>>,
  specs: ReadonlyMap<string, FieldActionSpec>,
): Record<string, string> {
  const next: Record<string, string> = { ...values };
  const calcOrder = orderCalculatedFields(specs).filter((n) => specs.get(n)?.calc && specs.get(n)!.calc!.sources.length > 0);
  if (calcOrder.length === 0) return next;

  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const name of calcOrder) {
      const spec = specs.get(name)!;
      const calc = spec.calc!;
      const nums: number[] = [];
      for (const src of calc.sources) {
        if (src === name) continue;
        const parsed = parseNumericValue(next[src] ?? "");
        if (parsed !== null) nums.push(parsed);
      }
      let out = "";
      if (nums.length > 0) {
        let val = 0;
        switch (calc.op) {
          case "SUM":
            val = nums.reduce((a, b) => a + b, 0);
            break;
          case "AVG":
            val = nums.reduce((a, b) => a + b, 0) / nums.length;
            break;
          case "PRD":
            val = nums.reduce((a, b) => a * b, 1);
            break;
          case "MIN":
            val = Math.min(...nums);
            break;
          case "MAX":
            val = Math.max(...nums);
            break;
        }
        const raw = cleanNumberText(val);
        out = spec.format ? formatFieldValue(raw, spec.format) : raw;
      }
      if (next[name] !== out) {
        next[name] = out;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return next;
}

function textOf(v: unknown): string | undefined {
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  if (v instanceof PDFRawStream) {
    try {
      return new TextDecoder("utf-8").decode(decodePDFRawStream(v).decode());
    } catch {
      return new TextDecoder("latin1").decode(v.contents);
    }
  }
  if (v instanceof PDFStream) {
    try {
      return new TextDecoder("utf-8").decode(v.getContents());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function fieldNameForDict(dict: PDFDict): string | undefined {
  const parts: string[] = [];
  const seen = new Set<PDFDict>();
  let cur: unknown = dict;
  while (cur instanceof PDFDict && !seen.has(cur)) {
    seen.add(cur);
    const t = textOf(cur.lookup(PDFName.of("T")));
    if (t) parts.push(t);
    cur = cur.lookup(PDFName.of("Parent"));
  }
  return parts.length ? parts.reverse().join(".") : undefined;
}

function actionSpecOnDict(dict: PDFDict): FieldActionSpec | null {
  const aa = dict.lookup(PDFName.of("AA"));
  if (!(aa instanceof PDFDict)) return null;
  const kAct = aa.lookup(PDFName.of("K"));
  const fAct = aa.lookup(PDFName.of("F"));
  const vAct = aa.lookup(PDFName.of("V"));
  const cAct = aa.lookup(PDFName.of("C"));
  const kJs = kAct instanceof PDFDict ? textOf(kAct.lookup(PDFName.of("JS"))) : undefined;
  const fJs = fAct instanceof PDFDict ? textOf(fAct.lookup(PDFName.of("JS"))) : undefined;
  const vJs = vAct instanceof PDFDict ? textOf(vAct.lookup(PDFName.of("JS"))) : undefined;
  const cJs = cAct instanceof PDFDict ? textOf(cAct.lookup(PDFName.of("JS"))) : undefined;
  const format = fJs ? parseFormatAction(fJs) ?? undefined : undefined;
  const calc = cJs ? parseCalcAction(cJs) ?? undefined : undefined;
  if (!format && !calc && !kJs && !fJs && !vJs && !cJs) return null;
  return {
    ...(format ? { format } : {}),
    ...(calc ? { calc } : {}),
    ...(kJs ? { keystrokeJs: kJs } : {}),
    ...(fJs ? { formatJs: fJs } : {}),
    ...(vJs ? { validateJs: vJs } : {}),
    ...(cJs ? { calculateJs: cJs } : {}),
  };
}

/**
 * Read declarative `/AA /F`, `/AA /C` and raw `/AA` (`/K`, `/F`, `/V`, `/C`)
 * JavaScript actions for every named field in a loaded `PDFDocument`.
 */
export function readDocFieldActions(doc: PDFDocument): Map<string, FieldActionSpec> {
  const out = new Map<string, FieldActionSpec>();
  const merge = (name: string | undefined, spec: FieldActionSpec | null) => {
    if (!name || !spec) return;
    const prev = out.get(name);
    out.set(name, {
      ...(prev?.format || spec.format ? { format: spec.format ?? prev?.format } : {}),
      ...(prev?.calc || spec.calc ? { calc: spec.calc ?? prev?.calc } : {}),
      ...(prev?.keystrokeJs || spec.keystrokeJs ? { keystrokeJs: spec.keystrokeJs ?? prev?.keystrokeJs } : {}),
      ...(prev?.formatJs || spec.formatJs ? { formatJs: spec.formatJs ?? prev?.formatJs } : {}),
      ...(prev?.validateJs || spec.validateJs ? { validateJs: spec.validateJs ?? prev?.validateJs } : {}),
      ...(prev?.calculateJs || spec.calculateJs ? { calculateJs: spec.calculateJs ?? prev?.calculateJs } : {}),
    });
  };
  const walkArr = (arr: PDFArray) => {
    for (const ref of arr.asArray()) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      merge(fieldNameForDict(d), actionSpecOnDict(d));
      const kids = doc.context.lookup(d.get(PDFName.of("Kids")));
      if (kids instanceof PDFArray) walkArr(kids);
    }
  };
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  const fields = acro instanceof PDFDict ? doc.context.lookup(acro.get(PDFName.of("Fields"))) : undefined;
  if (fields instanceof PDFArray) walkArr(fields);

  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const name = fieldNameForDict(w);
      merge(name, actionSpecOnDict(w));
      const parent = w.lookup(PDFName.of("Parent"));
      if (parent instanceof PDFDict) {
        merge(fieldNameForDict(parent) ?? name, actionSpecOnDict(parent));
      }
    }
  }
  return out;
}

/** Read field names listed in `/AcroForm /CO` (Calculation Order). */
export function readCalcOrder(doc: PDFDocument): string[] {
  const acro = doc.context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  if (!(acro instanceof PDFDict)) return [];
  const co = doc.context.lookup(acro.get(PDFName.of("CO")));
  if (!(co instanceof PDFArray)) return [];
  const out: string[] = [];
  for (const ref of co.asArray()) {
    const d = doc.context.lookup(ref);
    const name = d instanceof PDFDict ? fieldNameForDict(d) : undefined;
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Load a PDF from bytes and read `/AcroForm /CO` field calculation order. */
export async function readDocCalcOrder(pdf: ArrayBuffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  return readCalcOrder(doc);
}

/** Read declarative `/AA` format and calculation actions from PDF bytes. */
export async function readFieldActions(pdf: ArrayBuffer): Promise<Map<string, FieldActionSpec>> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: false });
  return readDocFieldActions(doc);
}

