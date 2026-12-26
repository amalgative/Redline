import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every `invoke("name", { … })` must pass the KEYS the Rust command declares.
 *
 * ⚠⚠ **`ipcSeam.test.ts` next door guards the command NAME and stops there.**
 * A call naming a registered command and passing the wrong argument key is
 * invisible to both compilers for the same reason the name was: the keys are an
 * object literal in TypeScript and identifiers in a Rust signature. `tsc` is
 * happy, `cargo` is happy, `vite build` is happy, and the call throws at runtime
 * the first time a user reaches it — `invalid args` rather than `command not
 * found`, which is the only difference.
 *
 * ⚠ **Tauri renames the parameters, which is what makes this worth a guard.**
 * A Rust `pdf_base64` is `pdfBase64` on the JS side. So the two sides are
 * DELIBERATELY spelled differently and cannot be compared by eye — you are
 * checking a transformation, not an equality, and `amed_embed_pdf` genuinely
 * does take `{ path, pdfBase64 }` against `(path: String, pdf_base64: String)`.
 *
 * ⚠⚠ **The camelCase rule is the MACRO's default, measured rather than
 * recalled** — `ArgumentCase::Camel` is the initial value in `tauri-macros`'
 * wrapper attributes, and `#[tauri::command(rename_all = "snake_case")]` is what
 * overrides it. That crate is not in this repo and its path carries a registry
 * hash, so instead of reading it from here the test below asserts **no command
 * in this tree uses `rename_all` at all**. That keeps the assumption true by
 * construction: the day somebody needs the override, this guard fails and gets
 * taught about it, rather than silently checking the wrong rule.
 *
 * ## ⚠⚠ What this does NOT cover, stated because a skip reads as a pass
 *
 * **Nested serde struct FIELDS follow the opposite rule.** `print_spool` takes
 * an `opts: SpoolOptions`, and `SpoolOptions` is a plain `#[derive(Deserialize)]`
 * with no `rename_all`, so serde wants its fields **verbatim** — which is why
 * `spool.ts` correctly sends `job_name` and not `jobName` inside that object.
 * This guard reads the command's own parameters only; it treats `opts` as one
 * key and never looks inside it. A wrong field name in there is a silent `None`
 * on an `Option`, not an error — exactly the failure mode `input_slot`'s own
 * comment warns about. That seam is unguarded and is a separate job.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/**
 * ⚠ `fileURLToPath`, never `new URL(…).pathname` — `.pathname` percent-encodes
 * and every repo under `~/Dev` has a deliberate SPACE in its directory name.
 * The same note is on `ipcSeam.test.ts`; it is load-bearing in both.
 */
const SRC = join(HERE, "..");
const TAURI_SRC = join(SRC, "..", "src-tauri", "src");
const LIB_RS = join(TAURI_SRC, "lib.rs");

/**
 * ⚠⚠ **STRIP COMMENTS BEFORE ANY SOURCE-TEXT SCAN.** Three guards in this repo
 * have fired on the prose describing the very defect they guard, and this file
 * is a prime candidate: the header above spells out `invoke("name", { … })`.
 *
 * ⚠ Same shape as `ui/classNames.test.ts`'s, deliberately, rather than a fourth
 * variant. It strips `//` only at the START of a line, which is what keeps it
 * from mangling a `"https://…"` sitting in the middle of one.
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^\s*\*.*$/gm, "");
}

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

/**
 * Types Tauri INJECTS. These are never sent from JavaScript, and demanding them
 * would fail every command that takes an `AppHandle` — which is most of them.
 */
const INJECTED = /^(AppHandle|Window|WebviewWindow|Webview|State|Request|Channel|CommandScope|GlobalScope)\b/;

interface Param {
  rust: string;
  js: string;
}

function rustFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...rustFiles(p));
    else if (e.name.endsWith(".rs")) out.push(p);
  }
  return out;
}

/** Split a Rust parameter list on top-level commas — `Vec<String>` has its own. */
function splitParams(blob: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of blob) {
    if ("<([".includes(ch)) depth++;
    if (">)]".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const COMMAND = /#\[tauri::command([^\]]*)\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-z_0-9]+)\s*\(([\s\S]*?)\)\s*(?:->|\{)/g;

function commands(): { map: Map<string, Param[]>; renamed: string[]; rawBody: Set<string> } {
  const map = new Map<string, Param[]>();
  const renamed: string[] = [];
  const rawBody = new Set<string>();
  for (const file of rustFiles(TAURI_SRC)) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const m of src.matchAll(COMMAND)) {
      const [, attr, name, blob] = m;
      if (/rename_all/.test(attr!)) renamed.push(`${name} (${relative(TAURI_SRC, file)})`);
      const params: Param[] = [];
      for (const raw of splitParams(blob!)) {
        const mm = /^\s*([a-z_0-9]+)\s*:\s*([\s\S]+)$/.exec(raw);
        if (!mm) continue;
        const ty = mm[2]!.trim();
        if (/^(?:tauri::ipc::)?Request\b/.test(ty)) rawBody.add(name!);
        if (INJECTED.test(ty)) continue;
        params.push({ rust: mm[1]!, js: camel(mm[1]!) });
      }
      map.set(name!, params);
    }
  }
  return { map, renamed, rawBody };
}

/** Command names inside `generate_handler![…]` — the same read `ipcSeam` does. */
function registered(): Set<string> {
  const src = readFileSync(LIB_RS, "utf8");
  const open = src.indexOf("generate_handler![");
  assert.ok(open >= 0, "no generate_handler! in lib.rs — has the invoke seam moved?");
  const start = open + "generate_handler![".length;
  const end = src.indexOf("]", start);
  const block = src.slice(start, end);
  return new Set([...block.matchAll(/(?:[a-z_0-9]+\s*::\s*)+([a-z_0-9]+)/g)].map((m) => m[1]!));
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const INVOKE = /invoke\s*(?:<[\s\S]*?>)?\s*\(\s*["']([a-z_0-9]+)["']\s*(,)?/g;

interface Call {
  command: string;
  /** Top-level keys, or `null` when the argument is not an object literal. */
  keys: string[] | null;
  where: string;
}

/**
 * ⚠ Three shapes, and the middle one is real: `invoke("x")`, `invoke("x",\n)`
 * with a TRAILING COMMA and no argument at all (`printers_list` is written that
 * way today), and `invoke("x", { … })`. A reader that treated the trailing comma
 * as "an argument I could not parse" would report a false mismatch on a correct
 * call; one that treated a genuinely dynamic argument as "no arguments" would
 * report a correct match on a call it never read. They must be distinguished.
 */
function parseCalls(text: string, where: (i: number) => string): Call[] {
  const found: Call[] = [];
  for (const m of text.matchAll(INVOKE)) {
    let keys: string[] | null = [];
    if (m[2]) {
      let i = m.index! + m[0].length;
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text[i] === ")") keys = [];
      else if (text[i] !== "{") keys = null;
      else {
        let depth = 0;
        const start = i;
        for (; i < text.length; i++) {
          if (text[i] === "{") depth++;
          else if (text[i] === "}") {
            depth--;
            if (depth === 0) {
              i++;
              break;
            }
          }
        }
        const body = text.slice(start + 1, i - 1);
        const parts: string[] = [];
        let d = 0;
        let cur = "";
        for (const ch of body) {
          if ("{[(".includes(ch)) d++;
          if ("}])".includes(ch)) d--;
          if (ch === "," && d === 0) {
            parts.push(cur);
            cur = "";
          } else cur += ch;
        }
        if (cur.trim()) parts.push(cur);
        keys = parts.map((k) => /^\s*([A-Za-z_$][\w$]*)/.exec(k)?.[1]).filter((k): k is string => Boolean(k));
      }
    }
    found.push({ command: m[1]!, keys, where: where(m.index!) });
  }
  return found;
}

function invocations(): Call[] {
  const out: Call[] = [];
  for (const file of sources(SRC)) {
    const text = stripComments(readFileSync(file, "utf8"));
    out.push(...parseCalls(text, (i) => `${relative(SRC, file)}:${text.slice(0, i).split("\n").length}`));
  }
  return out;
}

test("⚠ the sweep is actually reading both sides", () => {
  // A sweep that reads nothing PASSES and reports the seam sound forever. The
  // same opening `ipcSeam` has, for the same reason.
  const { map } = commands();
  const inv = invocations();
  assert.ok(map.size >= 40, `only ${map.size} Rust commands parsed — src-tauri is not being read`);
  assert.ok(inv.length >= 40, `only ${inv.length} invocations found — the sources are not being read`);
  assert.ok(
    [...map.values()].filter((p) => p.length).length >= 20,
    "no command was parsed as taking arguments — the parameter reader is broken, and a guard " +
      "that expects no keys anywhere agrees with every call ever written",
  );
});

test("⚠⚠ the Rust reader finds every command that is REGISTERED", () => {
  /**
   * ⚠⚠ Without this, a command whose signature the regex cannot parse is simply
   * absent from the map — and an absent command is one nothing is checked
   * against. A skip reads as a pass. `generate_handler!` is an independent
   * instrument for the same question, so the two disagreeing is the alarm.
   */
  const { map } = commands();
  const missing = [...registered()].filter((c) => !map.has(c));
  assert.deepEqual(missing, [], "these are registered but their signatures were not parsed — the reader is under-covering");
});

test("⚠⚠ every invoked command is passed the keys its Rust signature declares", () => {
  const { map } = commands();
  const wrong: string[] = [];
  for (const call of invocations()) {
    const params = map.get(call.command);
    // A command that is not registered at all is `ipcSeam`'s finding, not this
    // one. Reporting it here too would make one defect fail two guards.
    if (!params) continue;
    if (call.keys === null) continue;
    const expect = params.map((p) => p.js).sort();
    const got = [...call.keys].sort();
    const missing = expect.filter((e) => !got.includes(e));
    const extra = got.filter((g) => !expect.includes(g));
    if (missing.length || extra.length) {
      wrong.push(
        `${call.command} (${call.where}) — Rust declares [${params.map((p) => p.rust).join(", ")}] ` +
          `so it wants [${expect.join(", ")}]; the call passes [${got.join(", ")}]` +
          (missing.length ? `; MISSING ${missing.join(", ")}` : "") +
          (extra.length ? `; UNEXPECTED ${extra.join(", ")}` : ""),
      );
    }
  }
  assert.deepEqual(
    wrong,
    [],
    'these would throw "invalid args" at runtime — Tauri lower-camelCases each Rust parameter, ' +
      "so a snake_case key or a typo typechecks on both sides and fails only when a user reaches it",
  );
});

test("⚠ a dynamic argument object is REPORTED, never silently skipped", () => {
  /**
   * A call passing a variable instead of a literal cannot be checked, and the
   * dangerous outcome is that it quietly counts as fine. Raw binary IPC
   * commands (`req: tauri::ipc::Request<'_>`) pass a `Uint8Array` body and
   * JSON headers rather than a Tauri args object literal, so they are tracked
   * explicitly via `rawBody` and verified to declare no mixed JSON parameters.
   */
  const { map, rawBody } = commands();
  assert.ok(rawBody.size >= 11, `expected >= 11 raw Request commands, found ${rawBody.size}`);
  for (const cmd of rawBody) {
    assert.equal(
      (map.get(cmd) ?? []).length,
      0,
      `raw Request command "${cmd}" must not mix Request body with JSON parameters`,
    );
  }
  const dynamic = invocations().filter((c) => c.keys === null && !rawBody.has(c.command));
  assert.deepEqual(
    dynamic.map((c) => `${c.command} (${c.where})`),
    [],
    "this guard cannot read these arguments. Pass an object literal, or teach this test how to " +
      "resolve them — do not delete the assertion, which is the only thing recording that they are unchecked",
  );
});

test("⚠⚠ no command overrides the argument case, which is the rule this guard assumes", () => {
  // `#[tauri::command(rename_all = "snake_case")]` makes the camelCase mapping
  // above wrong for that one command. Fail loudly rather than check the wrong rule.
  const { renamed } = commands();
  assert.deepEqual(
    renamed,
    [],
    "these override Tauri's camelCase default, so the comparison in this file does not apply to them — " +
      "teach the reader about rename_all before landing this",
  );
});

test("⚠⚠ the reader is not fooled by an invoke quoted in a COMMENT", () => {
  // The exact trap this repo hit three times on 2026-08-28, twice in one day:
  // a guard firing on the prose that documents it. The header of THIS file
  // contains a worked example naming a wrong key, so the stripper is load-bearing.
  const fixture = stripComments(`
    /** ⚠ It used to be invoke("amed_open", { wrongKey }) and that threw. */
    // and invoke("amed_save", { alsoWrong })
    const x = await invoke("amed_open", { path });
  `);
  const calls = parseCalls(fixture, () => "fixture");
  assert.deepEqual(
    calls.map((c) => `${c.command}:${c.keys?.join("|")}`),
    ["amed_open:path"],
    "the comment stripper is not working — a doc comment would be scanned as a call",
  );
});

test("⚠ the three call shapes are told apart", () => {
  // No argument; a TRAILING COMMA and no argument (how printers_list is written);
  // an argument that is not a literal. The middle one is a correct call and must
  // not be reported, the last one must not be mistaken for it.
  const none = parseCalls(`invoke("printers_list")`, () => "f");
  assert.deepEqual(none[0]!.keys, [], "a no-argument call must read as no keys");

  const trailing = parseCalls(`await invoke<Row[]>(\n  "printers_list",\n);`, () => "f");
  assert.deepEqual(trailing[0]!.keys, [], "a trailing comma is not an argument — this is a correct call");

  const dyn = parseCalls(`invoke("amed_open", args)`, () => "f");
  assert.equal(dyn[0]!.keys, null, "a non-literal argument must read as unknown, never as empty");

  const literal = parseCalls(`invoke("amed_embed_pdf", { path, pdfBase64 })`, () => "f");
  assert.deepEqual(literal[0]!.keys, ["path", "pdfBase64"]);
});

test("⚠ injected parameters are not demanded from JavaScript", () => {
  // Most commands take an AppHandle Tauri supplies. A reader that counted it
  // would report every one of them as missing an argument — a guard that is red
  // on correct code gets deleted, and takes the real check with it.
  const { map } = commands();
  assert.deepEqual(map.get("settings_save"), [{ rust: "json", js: "json" }]);
  assert.deepEqual(map.get("secret_set"), [
    { rust: "provider", js: "provider" },
    { rust: "key", js: "key" },
  ]);
  // And the renaming itself, on the command that actually exercises it.
  assert.deepEqual(map.get("amed_embed_pdf"), [
    { rust: "path", js: "path" },
    { rust: "pdf_base64", js: "pdfBase64" },
  ]);
});
