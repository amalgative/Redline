import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A Rust struct crossing the invoke bridge must be sent the KEYS serde wants.
 *
 * ⚠⚠ **THIS IS THE SEAM `invokeArgs.test.ts` STATES IT DOES NOT COVER, AND THE
 * RULE IS THE OPPOSITE ONE.** Tauri lower-camelCases a command's own
 * PARAMETERS — always, by macro default. serde does **nothing of the kind** to a
 * struct's FIELDS: it wants them **verbatim** unless that struct carries its own
 * `#[serde(rename_all = …)]`. So two conventions meet inside one `invoke` call,
 * and which applies depends on how deep in the object you are.
 *
 * ⚠⚠ **AND THE FAILURE IS SILENT, WHICH IS WHY IT IS WORTH A MACHINE.** Measured
 * out of serde-1.0.229's src/private/de.rs — the crate's own source in the cargo
 * registry, written without backticks because it is NOT a file in this repo and
 * sourceHygiene's path sweep is right to say so; it caught this on the way in —
 * `missing_field`'s
 * deserializer implements `deserialize_option` as `visitor.visit_none()`. So a
 * missing `Option<T>` field is **`None`, not an error** — with or without
 * `#[serde(default)]`. A misspelled optional key does not throw, does not warn,
 * and produces a value the Rust side treats as "the user did not ask for this".
 *
 * ## ⚠⚠ The measured picture, and the one that is safe BY ACCIDENT
 *
 * | struct | `rename_all` | multi-word fields |
 * |---|---|---|
 * | `CommitRow` | camelCase | `parent_hash`, `pdf_hash`, `schema_version` |
 * | `EntryRow` | camelCase | `markup_id`, `blob_hash` |
 * | `TagRow` | camelCase | `commit_hash` |
 * | `BlobRow` | **NONE** | — |
 * | `SpoolOptions` | **NONE** | `input_slot`, `job_name` |
 *
 * `BlobRow` sits in the same file as three camelCase neighbours and does not
 * follow them. It is indistinguishable today **only because both its fields are
 * single words**, where the two spellings coincide. Add one multi-word field and
 * it silently needs snake_case while everything around it needs camelCase.
 * `SpoolOptions` is the same rule already biting: `spool.ts` writes `job_name`
 * by hand — correctly, and one character from a silent `None`.
 *
 * ⚠ Nothing here is wrong today. This is prevention, and it is recorded as
 * prevention: the tests below went green on first run against the real tree.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const TAURI_SRC = join(SRC, "..", "src-tauri", "src");

const stripRust = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const stripTs = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/^\s*\*.*$/gm, "");

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

function rustFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...rustFiles(p));
    else if (e.name.endsWith(".rs")) out.push(p);
  }
  return out;
}

interface Field {
  rust: string;
  /** What serde will look for on the wire, under this struct's own rule. */
  wire: string;
  optional: boolean;
}
interface Struct {
  name: string;
  renameAll: string | null;
  fields: Field[];
  where: string;
}

const STRUCT =
  /#\[derive\(([^\]]*)\)\]\s*((?:#\[serde\([^\]]*\)\]\s*)*)pub struct (\w+)\s*\{([^}]*)\}/g;

function deserializeStructs(): Map<string, Struct> {
  const out = new Map<string, Struct>();
  for (const file of rustFiles(TAURI_SRC)) {
    const src = stripRust(readFileSync(file, "utf8"));
    for (const m of src.matchAll(STRUCT)) {
      const [, derives, attrs, name, body] = m;
      if (!/Deserialize/.test(derives!)) continue;
      const rn = /rename_all\s*=\s*"([^"]+)"/.exec(attrs!)?.[1] ?? null;
      const fields: Field[] = [];
      for (const fm of body!.matchAll(/pub\s+(\w+)\s*:\s*([^,]+),?/g)) {
        const rust = fm[1]!;
        const ty = fm[2]!.trim();
        // ⚠ Only camelCase is implemented, because only camelCase is used. Any
        // other value fails loudly below rather than being silently mis-applied.
        const wire = rn === "camelCase" ? camel(rust) : rust;
        fields.push({ rust, wire, optional: /^Option\s*</.test(ty) });
      }
      out.set(name!, { name: name!, renameAll: rn, fields, where: relative(TAURI_SRC, file) });
    }
  }
  return out;
}

/** Named types used as a `#[tauri::command]` PARAMETER, unwrapped from Vec/Option. */
function commandParamTypes(): Map<string, string> {
  const out = new Map<string, string>();
  const CMD = /#\[tauri::command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-z_0-9]+)\s*\(([\s\S]*?)\)\s*(?:->|\{)/g;
  for (const file of rustFiles(TAURI_SRC)) {
    const src = stripRust(readFileSync(file, "utf8"));
    for (const m of src.matchAll(CMD)) {
      for (const p of m[2]!.split(/,(?![^<]*>)/)) {
        const ty = /:\s*([\s\S]+)$/.exec(p.trim())?.[1]?.trim();
        if (!ty) continue;
        const bare = ty.replace(/^Vec\s*<\s*/, "").replace(/^Option\s*<\s*/, "").replace(/\s*>\s*$/, "").trim();
        if (/^[A-Z]\w*$/.test(bare)) out.set(bare, m[1]!);
      }
    }
  }
  return out;
}

/**
 * How a struct's wire object is BUILT on the TypeScript side. The distinction is
 * real and getting it wrong would make this guard nonsense:
 *
 * - `passthrough` — an app interface is handed straight to `invoke`, so the
 *   INTERFACE is the wire shape and its property names must match serde's.
 * - `literal` — the wire object is assembled at the call site, so the interface
 *   is internal and only the LITERAL matters. `SpoolOptions` is this: the app
 *   type says `jobName`, and `spool.ts` translates it to `job_name` on the way
 *   out. Comparing the interface there would report a defect that is not one.
 */
const BRIDGED: {
  rust: string;
  mode: "passthrough" | "literal";
  file: string;
  /** `passthrough`: the interface name. `literal`: the text the object follows. */
  anchor: string;
  /** Optional fields deliberately never sent, each with a reason. */
  omitted?: Record<string, string>;
}[] = [
  /**
   * The macOS menu bar's tree (`appmenu.rs` ← `ui/nativeMenu.ts`).
   *
   * ⚠ `passthrough`: TypeScript declares the shape as an interface and hands the
   * object straight to `invoke`, so the interface IS the wire spelling.
   * ⚠ `NativeItem` is registered too because it is the recursive half, and
   * `separatorBefore` is the only multi-word field on either side — exactly the
   * one a missing `rename_all` would silently drop, leaving every separator in
   * the menu bar in the wrong place with nothing failing.
   */
  { rust: "NativeMenu", mode: "passthrough", file: "ui/nativeMenu.ts", anchor: "NativeMenu" },
  { rust: "NativeItem", mode: "passthrough", file: "ui/nativeMenu.ts", anchor: "NativeItem" },
  /**
   * DocuSign's send request (`docusign/commands.rs` ← `ipc/commands.ts`).
   *
   * ⚠⚠ **THIS TEST CAUGHT THE MISSING `rename_all` BEFORE A SINGLE CALL SITE
   * EXISTED.** Both structs were written with snake_case fields and no
   * `#[serde(rename_all = "camelCase")]`, so serde would have wanted
   * `page_index` verbatim while every TypeScript caller sent `pageIndex` — and
   * the failure would have arrived as a deserialisation error naming a field
   * the author was certain they had sent. Caught by a sweep, on a struct
   * nothing called yet.
   * ⚠ `TabRequest` is registered too because it is the nested half, and
   * `pageX0`/`pageY0` are exactly the fields a wrong spelling would drop
   * silently — leaving every tab on a trimmed sheet off by the CropBox origin.
   */
  { rust: "SignerRequest", mode: "passthrough", file: "ipc/commands.ts", anchor: "DocusignSignerRequest" },
  { rust: "TabRequest", mode: "passthrough", file: "ipc/commands.ts", anchor: "DocusignTabRequest" },
  { rust: "SignAppearanceInput", mode: "passthrough", file: "ipc/commands.ts", anchor: "SignAppearancePayload" },
  { rust: "PopoutMeta", mode: "passthrough", file: "ui/shell/popout.ts", anchor: "PopoutMeta" },
  { rust: "PopoutBounds", mode: "passthrough", file: "ui/shell/popout.ts", anchor: "PopoutBounds" },
  { rust: "CommitRow", mode: "passthrough", file: "engine/version/repo.ts", anchor: "Commit" },
  { rust: "EntryRow", mode: "passthrough", file: "engine/version/repo.ts", anchor: "CommitEntry" },
  { rust: "BlobRow", mode: "passthrough", file: "engine/version/repo.ts", anchor: "Blob" },
  {
    rust: "SpoolOptions",
    mode: "literal",
    file: "engine/print/spool.ts",
    anchor: "opts: {",
    /**
     * ⚠⚠ **`input_slot` USED TO SIT IN `omitted` HERE, AND REMOVING IT IS THE
     * POINT OF THAT CHANGE — not tidying up after it.** The loop below
     * `continue`s on every field named in `omitted` BEFORE it compares
     * anything, so an entry left behind after the field is wired does not
     * become stale prose: it goes on EXEMPTING the field from the one check
     * that should now cover it, silently and for ever.
     *
     * ⚠ The note that was here also pointed at `ui/common/PlotPrintControls.tsx`
     * as the surface, and that was wrong for THIS repo — nothing imports that
     * file; it is byte-pinned to Draft's copy and reachable from no live code
     * here. The dialog a user actually reaches is `ui/PrintDialog.tsx`, and
     * that is where the picker landed. *A comment naming the wrong file is not
     * a small error when it is the only thing telling the next person where to
     * look.*
     */
  },
];

/** Property names of `export interface X { … }`, top level only. */
function interfaceFields(src: string, name: string): string[] {
  const at = src.indexOf(`interface ${name} {`);
  assert.notEqual(at, -1, `interface ${name} not found — has it been renamed?`);
  let depth = 0;
  let i = src.indexOf("{", at);
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = src.slice(start + 1, i);
  return [...body.matchAll(/^\s*(\w+)\??\s*:/gm)].map((m) => m[1]!);
}

/** Top-level keys of the object literal that follows `anchor`. */
function literalKeys(src: string, anchor: string): string[] {
  const at = src.indexOf(anchor);
  assert.notEqual(at, -1, `anchor ${JSON.stringify(anchor)} not found — has the call site moved?`);
  let i = src.indexOf("{", at);
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = src.slice(start + 1, i);
  const keys: string[] = [];
  let d = 0;
  let cur = "";
  for (const ch of body) {
    if ("{[(".includes(ch)) d++;
    if ("}])".includes(ch)) d--;
    if (ch === "," && d === 0) {
      keys.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) keys.push(cur);
  return keys.map((k) => /^\s*(\w+)/.exec(k)?.[1]).filter((k): k is string => Boolean(k));
}

const readTs = (rel: string) => stripTs(readFileSync(join(SRC, rel), "utf8"));

test("⚠ the readers are actually reading both sides", () => {
  const structs = deserializeStructs();
  assert.ok(structs.size >= 5, `only ${structs.size} Deserialize structs parsed — src-tauri is not being read`);
  assert.ok(
    [...structs.values()].some((s) => s.renameAll === "camelCase") &&
      [...structs.values()].some((s) => s.renameAll === null),
    "both rename conventions must be present, or the reader is collapsing them and this guard is checking one rule twice",
  );
  assert.ok(commandParamTypes().size >= 3, "no struct-typed command parameters found — the signature reader is broken");
});

test("⚠⚠ every struct-typed command parameter is registered here", () => {
  /**
   * ⚠ Completeness, because a skip reads as a pass. A new struct crossing the
   * bridge must force a DECISION about how its keys are spelled, rather than
   * arriving unchecked because nobody remembered this file.
   */
  const structs = deserializeStructs();
  const known = new Set(BRIDGED.map((b) => b.rust));
  const unregistered = [...commandParamTypes()]
    .filter(([ty]) => structs.has(ty))
    .filter(([ty]) => !known.has(ty))
    .map(([ty, cmd]) => `${ty} (parameter of ${cmd})`);
  assert.deepEqual(
    unregistered,
    [],
    "these Rust structs cross the invoke bridge and nothing checks their field spelling. Add them " +
      "to BRIDGED with the mode that matches how TypeScript builds them.",
  );
});

test("⚠⚠ only camelCase or verbatim — an unimplemented rename rule must not pass silently", () => {
  const bad = [...deserializeStructs().values()]
    .filter((s) => s.renameAll !== null && s.renameAll !== "camelCase")
    .map((s) => `${s.name} (${s.where}) uses rename_all = "${s.renameAll}"`);
  assert.deepEqual(bad, [], "this file only implements camelCase and verbatim. Teach it the new rule before landing it.");
});

test("⚠⚠ the keys TypeScript sends are the keys serde asks for", () => {
  const structs = deserializeStructs();
  const wrong: string[] = [];
  for (const b of BRIDGED) {
    const s = structs.get(b.rust);
    assert.ok(s, `${b.rust} is registered but no longer exists in src-tauri`);
    const src = readTs(b.file);
    const got = b.mode === "passthrough" ? interfaceFields(src, b.anchor) : literalKeys(src, b.anchor);
    const omitted = Object.keys(b.omitted ?? {});

    for (const f of s!.fields) {
      if (got.includes(f.wire)) continue;
      if (f.optional && omitted.includes(f.rust)) continue;
      wrong.push(
        `${b.rust}.${f.rust} → serde wants "${f.wire}" (rename_all=${s!.renameAll ?? "NONE"}), ` +
          `and ${b.file} sends [${got.join(", ")}]` +
          (f.optional
            ? ". ⚠⚠ It is an Option, so this does NOT throw — it is a SILENT None. Send it, or " +
              "list it in `omitted` with the reason."
            : "."),
      );
    }
    for (const key of got) {
      if (s!.fields.some((f) => f.wire === key)) continue;
      wrong.push(`${b.file} sends "${key}", which ${b.rust} does not declare — serde ignores it, silently.`);
    }
  }
  assert.deepEqual(wrong, [], "struct fields crossing the invoke bridge do not agree");
});

test("⚠⚠ a struct with NO rename_all must not grow a multi-word field", () => {
  /**
   * ⚠⚠ **`BlobRow` IS SAFE BY ACCIDENT AND THIS IS THE ASSERTION THAT SAYS SO.**
   * It carries no `rename_all` while three neighbours in the same file do, and
   * that is invisible because `hash` and `json` are single words, where the two
   * spellings coincide. The first multi-word field added to it silently needs
   * snake_case on the wire while everything around it needs camelCase.
   *
   * ⚠ `SpoolOptions` is the deliberate exception: it already has two, and
   * `spool.ts` writes `job_name` verbatim on purpose. Listed by name so the rule
   * stays sharp for everything else rather than being softened for all.
   */
  const ALLOWED = new Set(["SpoolOptions"]);
  const risky = [...deserializeStructs().values()]
    .filter((s) => s.renameAll === null && !ALLOWED.has(s.name))
    .flatMap((s) =>
      s.fields
        .filter((f) => f.rust.includes("_"))
        .map((f) => `${s.name}.${f.rust} (${s.where}) — no rename_all, so serde wants it VERBATIM`),
    );
  assert.deepEqual(
    risky,
    [],
    "add #[serde(rename_all = \"camelCase\")] to match its neighbours, or send the snake_case key " +
      "deliberately and add the struct to ALLOWED with the reason",
  );
});

/* ── the TS side of the same seam: interface → wire literal ────────────────── */

/**
 * ⚠⚠ **A GUARD THAT DISCARDS A FIELD CANNOT ALSO BE THE GUARD THAT VALIDATES
 * IT — and every test above this line is keyed on the RUST struct.**
 *
 * `input_slot` sits in `SpoolOptions`'s `omitted` list with a long reason, so
 * the tests above are satisfied by it being absent. That is correct for the
 * direction they check. **It also means they cannot see the direction that will
 * actually bite**, which runs the other way:
 *
 * 1. somebody wiring the plot dialog adds `inputSlot` to the TS `SpoolOptions`;
 * 2. `spoolOptionsFor()` and `spool()` each rebuild their object as an EXPLICIT
 *    FIELD WHITELIST — neither spreads its input;
 * 3. so the interface now promises a tray, `tsc` is clean, every test above
 *    still passes because `input_slot` is still in `omitted` — and the value
 *    reaches neither the payload nor the printer;
 * 4. Rust's `input_slot` is `#[serde(default)]`, so an absent field is `None`
 *    with no error, and the job prints from the default tray in silence.
 *
 * ⚠⚠ **THERE ARE TWO SITES AND THE SECOND IS THE ONE THAT GETS MISSED.** A
 * careful person adding the field will very likely also fill it in
 * `spoolOptionsFor` — that one is named after the options and reads like the
 * place. `spool()` is a transport function two screens away whose literal
 * happens to be where the wire shape is really decided. Both are asserted below,
 * separately, so a half-wiring names the half that is missing.
 *
 * ⚠ This asserts the field REACHES THE PAYLOAD. It cannot assert the tray is
 * honoured — that needs a plot dialog that does not exist yet and a printer
 * nobody here can drive. It closes the silent-loss gap, not the feature.
 */
const SPOOL = readTs("engine/print/spool.ts");

/** serde wants `SpoolOptions`'s fields VERBATIM — the struct has no rename_all. */
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The keys of the object literal returned by `name`'s `return { … }`. */
function returnedKeys(src: string, name: string): string[] {
  const at = src.indexOf(`export function ${name}(`);
  assert.notEqual(at, -1, `${name} not found in spool.ts — has it been renamed?`);
  const ret = src.indexOf("return {", at);
  assert.notEqual(ret, -1, `${name} no longer returns an object literal`);
  return literalKeys(src.slice(ret), "return {");
}

test("⚠⚠ every SpoolOptions field reaches spool()'s wire payload — site 2, the one that gets missed", () => {
  const declared = interfaceFields(SPOOL, "SpoolOptions");
  const sent = literalKeys(SPOOL, "opts: {");
  assert.ok(declared.length >= 5, `only ${declared.length} SpoolOptions fields parsed — the reader is broken`);
  assert.ok(sent.includes("job_name"), "the payload reader is not reading spool()'s literal");

  const lost = declared.filter((f) => !sent.includes(f) && !sent.includes(snake(f)));
  assert.deepEqual(
    lost,
    [],
    `SpoolOptions declares [${lost.join(", ")}] and spool() does not send [${sent.join(", ")}]. ⚠⚠ ` +
      "spool() rebuilds its payload as an explicit whitelist rather than spreading `opts`, so adding " +
      "a field to the interface TYPECHECKS CLEAN AND SENDS NOTHING. Rust's matching fields are " +
      "`#[serde(default)]`, so the value becomes a silent `None` and the job runs with the default — " +
      "no error, anywhere. Add the key to the `opts: {` literal, snake_case, as `job_name` already is.",
  );
});

test("⚠⚠ every SpoolOptions field is FILLED by spoolOptionsFor — site 1", () => {
  const declared = interfaceFields(SPOOL, "SpoolOptions");
  const built = returnedKeys(SPOOL, "spoolOptionsFor");
  assert.ok(built.includes("copies"), "the builder reader is not reading spoolOptionsFor's literal");

  const unset = declared.filter((f) => !built.includes(f));
  assert.deepEqual(
    unset,
    [],
    `SpoolOptions declares [${unset.join(", ")}] and spoolOptionsFor() never sets it, so the value ` +
      "is `undefined` at every call site in the app. ⚠ Wiring it in `spool()` alone is not enough: " +
      "that forwards whatever it is given, and this is what gives it something. Set it here, or " +
      "delete it from the interface — an interface field nothing populates is a promise the app " +
      "does not keep.",
  );
});
