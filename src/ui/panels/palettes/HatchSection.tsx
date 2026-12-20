import { useRef, useState } from "react";
import { HATCH_IDS, HATCH_LABEL } from "../../../engine/scene/hatch";
import { mergeStarterHatchSets } from "../../../engine/palettes/starterPresets";
import { addFamily, addHatchPattern, addImportedPatterns, allCustomHatchPatterns, createHatchSet, deleteHatchPattern, deleteHatchSet, editFamily, normalizeFamily, patternSegments, removeFamily, renameHatchPattern, renameHatchSet, type CustomHatchPattern, type HatchFamily, type HatchPatternSet } from "../../../engine/palettes/hatchSets";
import { parsePatFile, patSummary, type PatParse } from "../../../engine/palettes/patFile";
import { parseNumberList, strictNumber } from "../../../engine/palettes/setRules";
import { Field, HatchPreview, NewNameForm, SetHead, type SetEditor } from "./paletteParts";

/* ══ §796 — HATCH PATTERNS ════════════════════════════════════════════════ */

/**
 * **`Feature_list.md` §796 — the hatch pattern editor and `.pat` import.**
 *
 * ## ⚠⚠ CLAUSE BY CLAUSE
 *
 * - *"preloaded with several default hatch patterns"* — the six from
 *   `scene/hatch.ts`, listed read-only and drawn through `hatchGeometry`.
 * - *"a hatch pattern editor allowing users to create their own patterns"* —
 *   built; a pattern is line families, each with an angle, an origin, offsets
 *   and a dash.
 * - *"AutoCAD patterns (.pat files) may be imported"* — built, by
 *   `engine/palettes/patFile.ts`, which **refuses what it cannot read and says
 *   so**.
 * - *"collected in sets"* — built.
 * - *"it will appear in the Hatch lists in the hatch dropdowns"* — built
 *   2026-10-02 (`ui/hatchChoices.ts`). A markup carries a SNAPSHOT
 *   (`customHatch`), the owner's "Copied into each markup", so the note at the
 *   foot of this section says editing here changes no markup already drawn.
 */
export function HatchSection({
  sets,
  edit,
  onApply,
}: {
  sets: HatchPatternSet[];
  edit: SetEditor<HatchPatternSet[]>;
  onApply?: (pattern: CustomHatchPattern) => void;
}) {
  const [creatingSet, setCreatingSet] = useState(false);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<PatParse | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const total = allCustomHatchPatterns(sets).length;
  const [importTargetId, setImportTargetId] = useState<string | null>(null);
  const destination = sets.find((s) => s.id === importTargetId) ?? sets[0];

  /**
   * Read a `.pat` file and land what survived.
   *
   * ⚠⚠ **The report is set BEFORE anything is stored and is shown whether or not
   * anything came in.** An import that reports only its successes is how a
   * half-read file looks fine — §H's rule here is detect · retain · report, and
   * a count of what did NOT come in is the report.
   */
  const importPat = async (file: File | null) => {
    if (!file || !destination) return;
    const text = await file.text().catch(() => null);
    const parsed = parsePatFile(text);
    setReport(parsed);
    if (parsed.patterns.length) {
      edit(
        "Import .pat patterns",
        (list) => addImportedPatterns(list, destination.id, parsed.patterns),
        `${parsed.patterns.length} into ${destination.name}`,
      );
    }
    setImportTargetId(null);
  };

  return (
    <section className="pal-set" data-testid="pal-hatches">
      <div className="pal-sethead">
        <span className="pal-name">Hatch patterns</span>
        <span className="pnl-count" data-testid="pal-hatch-count">
          {HATCH_IDS.length + total}
        </span>
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="pal-new-hatch-set" onClick={() => setCreatingSet(true)}>
          New set
        </button>
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          data-testid="palettes-load-aec-hatches"
          title="Load built-in AEC material hatch patterns (Concrete, Earth, CMU, Steel, Insulation, Gravel)"
          onClick={() => edit("Load AEC starter hatches", (list) => mergeStarterHatchSets(list), "AEC Materials")}
        >
          Load AEC Starters
        </button>
        {/* ⚠ Disabled WITH its reason when there is nowhere to import INTO, per
            the house rule the Folder panel sets and `pal-capture` follows. */}
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          data-testid="pal-import-pat"
          disabled={!destination}
          title={
            destination
              ? `Import .pat into “${destination.name}”`
              : "Create a hatch set first"
          }
          onClick={() => {
            setImportTargetId(sets[0]?.id ?? null);
            fileRef.current?.click();
          }}
        >
          Import .pat…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".pat,text/plain"
          hidden
          aria-label="Import .pat hatch patterns"
          data-testid="pal-pat-file"
          onChange={(e) => {
            void importPat(e.target.files?.[0] ?? null);
            // ⚠ Cleared so importing the SAME file twice fires `change` again.
            e.target.value = "";
          }}
        />
      </div>

      {creatingSet && (
        <NewNameForm
          placeholder="My patterns"
          testid="pal-new-hatch-set"
          onDone={(name) => {
            edit("New hatch set", (list) => createHatchSet(list, name), name);
            setCreatingSet(false);
          }}
        />
      )}

      {report && (
        <p
          className={`pnl-note ${report.fileRefusal || report.refused.length ? "pnl-note--warn" : ""}`}
          role="status"
          data-testid="pal-pat-report"
        >
          {patSummary(report)}
        </p>
      )}

      <p className="pnl-sub">Built in ({HATCH_IDS.length}) — read-only</p>
      {/* ⚠ Its own testid — see the line-style section's note. */}
      <ul className="pal-inv" role="list" data-testid="pal-hatch-builtin">
        {HATCH_IDS.map((id) => (
          <li className="pal-invrow" key={id}>
            <HatchPreview id={id} />
            <span className="pal-invlabel">{HATCH_LABEL[id]}</span>
          </li>
        ))}
      </ul>

      {sets.map((set) => (
        <div className="pal-subset" key={set.id} data-testid={`pal-hatch-set-${set.id}`}>
          <SetHead
            name={set.name}
            count={set.patterns.length}
            onRename={(n) => edit("Rename hatch set", (list) => renameHatchSet(list, set.id, n), n)}
            onDelete={() => edit("Delete hatch set", (list) => deleteHatchSet(list, set.id), set.name)}
          >
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              title={`Import .pat into “${set.name}”`}
              onClick={() => {
                setImportTargetId(set.id);
                fileRef.current?.click();
              }}
            >
              Import .pat…
            </button>
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid={`pal-new-hatch-${set.id}`}
              onClick={() => setCreatingIn(set.id)}
            >
              New pattern
            </button>
          </SetHead>

          {creatingIn === set.id && (
            <NewNameForm
              placeholder="My pattern"
              testid="pal-new-hatch"
              onDone={(name) => {
                edit("New hatch pattern", (list) => addHatchPattern(list, set.id, name), name);
                setCreatingIn(null);
              }}
            />
          )}

          {set.patterns.length === 0 && (
            <p className="pnl-note">
              Empty — use <strong>New pattern</strong>, or <strong>Import .pat…</strong> above.
            </p>
          )}

          <ul className="pal-inv" role="list">
            {set.patterns.map((pt) => (
              <li className="pal-style" key={pt.id} data-testid={`pal-hp-${pt.id}`}>
                <div className="pal-invrow">
                  <CustomHatchPreview pattern={pt} />
                  <span className="pal-invlabel">{pt.name}</span>
                  <span className="pnl-grow" />
                  {onApply && (
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid={`pal-hp-apply-${pt.id}`}
                      title={`Apply “${pt.name}” to selection or tool default`}
                      onClick={() => onApply(pt)}
                    >
                      Apply
                    </button>
                  )}
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    aria-expanded={open === pt.id}
                    data-testid={`pal-hp-edit-${pt.id}`}
                    onClick={() => setOpen(open === pt.id ? null : pt.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm danger"
                    onClick={() => edit("Delete hatch pattern", (list) => deleteHatchPattern(list, set.id, pt.id), pt.name)}
                  >
                    Delete
                  </button>
                </div>

                {open === pt.id && (
                  <div className="pal-els">
                    <div className="pnl-btnrow">
                      <Field
                        value={pt.name}
                        label="Pattern name"
                        width={110}
                        onCommit={(t) => {
                          edit("Rename hatch pattern", (list) => renameHatchPattern(list, set.id, pt.id, t), t);
                          return t.trim().length > 0;
                        }}
                      />
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        data-testid="pal-hp-add-family"
                        title="Add parallel line family"
                        onClick={() => edit("Add line family", (list) => addFamily(list, set.id, pt.id), pt.name)}
                      >
                        + line family
                      </button>
                    </div>
                    {pt.families.map((f, i) => (
                      <FamilyRow
                        key={i}
                        f={f}
                        index={i}
                        last={pt.families.length <= 1}
                        onPatch={(patch, label) => {
                          if (normalizeFamily({ ...f, ...patch }) === null) return false;
                          edit(label, (list) => editFamily(list, set.id, pt.id, i, patch), pt.name);
                          return true;
                        }}
                        onRemove={() => edit("Remove line family", (list) => removeFamily(list, set.id, pt.id, i), pt.name)}
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      <p className="pnl-note" data-testid="pal-hatch-use">
        Custom patterns appear in the <strong>Hatch</strong> picker and copy into each markup.
      </p>
    </section>
  );
}

/** One `.pat` definition line, as fields. ⚠ Indexed, because a family has no
 *  identity beyond its position — see `editFamily`. */
function FamilyRow({
  f,
  index,
  last,
  onPatch,
  onRemove,
}: {
  f: HatchFamily;
  index: number;
  last: boolean;
  onPatch: (patch: Partial<HatchFamily>, label: string) => boolean;
  onRemove: () => void;
}) {
  const pair = (text: string, key: "origin" | "delta", label: string): boolean => {
    const v = parseNumberList(text, -1e6, 1e6, 2);
    return v === null || v.length !== 2 ? false : onPatch({ [key]: [v[0], v[1]] as [number, number] }, label);
  };
  return (
    <div className="pal-el" data-testid={`pal-fam-${index}`}>
      <span className="pal-elkind">{index + 1}</span>
      <Field
        value={String(f.angle)}
        caption="deg"
        label="Angle (degrees)"
        testid={`pal-fam-angle-${index}`}
        width={40}
        onCommit={(t) => {
          const n = strictNumber(t);
          return n === null ? false : onPatch({ angle: n }, "Hatch angle");
        }}
      />
      <Field value={f.origin.join(" ")} caption="orig" label="Origin (x y)" width={56} onCommit={(t) => pair(t, "origin", "Hatch origin")} />
      <Field
        value={f.delta.join(" ")}
        caption="step"
        label="Shift along line, then spacing"
        testid={`pal-fam-delta-${index}`}
        width={56}
        onCommit={(t) => pair(t, "delta", "Hatch spacing")}
      />
      <Field
        value={f.dash.join(" ")}
        caption="dash"
        label="Dash lengths (negative = gap, empty = solid)"
        width={74}
        onCommit={(t) => {
          const d = parseNumberList(t, -1e6, 1e6, 16);
          return d === null ? false : onPatch({ dash: d }, "Hatch dash");
        }}
      />
      <button
        type="button"
        className="pnl-btn2 pnl-btn2--sm pnl-icon-x"
        disabled={last}
        aria-label={`Remove line family ${index + 1}`}
        title={last ? "At least one line family is required" : "Remove this family"}
        onClick={onRemove}
      >
        ✕
      </button>
    </div>
  );
}

/**
 * A custom pattern's preview, drawn from {@link patternSegments}.
 *
 * ⚠ Same `1 - y` flip as {@link HatchPreview}: the projection is mathematical
 * (y up, the PDF convention) and SVG grows downward. Only the mapping differs.
 * ⚠⚠ A truncated pattern SAYS SO rather than showing a clipped fill as if it
 * were the whole one — a pattern that looks plausible and is not is the exact
 * harm this whole section is arranged against.
 */
function CustomHatchPreview({ pattern }: { pattern: CustomHatchPattern }) {
  const S = 16;
  const { lines, truncated } = patternSegments(pattern, S);
  return (
    <svg
      className="pal-preview"
      viewBox={`0 0 ${S} ${S}`}
      role="img"
      aria-label={truncated ? `${pattern.name} — too dense to preview` : pattern.name}
      data-truncated={truncated ? "true" : "false"}
    >
      {lines.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={S - y1} x2={x2} y2={S - y2} stroke="currentColor" strokeWidth="0.6" />
      ))}
      {truncated && (
        <text x={S / 2} y={S / 2 + 3} fontSize="7" textAnchor="middle" fill="currentColor">
          !
        </text>
      )}
    </svg>
  );
}
