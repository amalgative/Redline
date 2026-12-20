import { useState } from "react";
import { LINE_STYLES } from "../../../engine/scene/markup";
import { mergeStarterLineStyleSets } from "../../../engine/palettes/starterPresets";
import { namedDash } from "../../../engine/render/dash";
import { LINE_STYLE_OPTS } from "../../lineStyles";
import { addElement, addLineStyle, allCustomLineStyles, createLineStyleSet, deleteLineStyle, deleteLineStyleSet, editElement, lineStylePreview, normalizeElement, removeElement, renameLineStyle, renameLineStyleSet, type CustomLineStyle, type LineStyleElement, type LineStyleSet } from "../../../engine/palettes/lineStyleSets";
import { parseNumberList, strictNumber } from "../../../engine/palettes/setRules";
import { Field, NewNameForm, SetHead, type SetEditor } from "./paletteParts";

/* ══ §725 — LINE STYLES ═══════════════════════════════════════════════════ */

/**
 * **`Feature_list.md` §725 — the line style editor.**
 *
 * ## ⚠⚠ WHAT IS BUILT HERE, CLAUSE BY CLAUSE
 *
 * - *"a line style editor allowing you to create your own line styles"* — built.
 * - *"can contain multiple lines, text and vector content"* — built; three
 *   element kinds, added and removed and edited per style.
 * - *"collected in sets"* — built, on `palettes.ts`'s set model.
 * - *"it will appear in the Style lists in the linesytles menu"* — built
 *   2026-10-02 (`ui/lineStyleChoices.ts`, drawn by `palettes/lineStylePath.ts`).
 *   A markup carries a SNAPSHOT (`customLine`), so the note at the foot of this
 *   section says editing here changes no markup already drawn.
 *
 * ## ⚠ THE EIGHT BUILT-INS ARE STILL READ FROM `namedDash`
 *
 * Unchanged from `9a728458`: the inventory calls the same function the canvas
 * and the exporter use. This section ADDS authoring beside it and does not
 * restate the eight — a third table of dash arrays is the drift `dash.ts` was
 * written to end.
 */
export function LineStyleSection({
  sets,
  edit,
  onApply,
}: {
  sets: LineStyleSet[];
  edit: SetEditor<LineStyleSet[]>;
  onApply?: (style: CustomLineStyle) => void;
}) {
  const [creatingSet, setCreatingSet] = useState(false);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // ⚠ `allCustomLineStyles`, not a hand-rolled reduce here and another one in
  // the hatch section: the flatten is the engine's, and it is the same function
  // a Style list will read when §725's application clause is built.
  const total = allCustomLineStyles(sets).length;

  return (
    <section className="pal-set" data-testid="pal-linestyles">
      <div className="pal-sethead">
        <span className="pal-name">Line styles</span>
        <span className="pnl-count" data-testid="pal-ls-count">
          {LINE_STYLES.length + total}
        </span>
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="pal-new-linestyle-set" onClick={() => setCreatingSet(true)}>
          New set
        </button>
        <button
          type="button"
          className="tool"
          data-testid="palettes-load-aec-lines"
          title="Load built-in AEC utility and site line styles (Gas, Water, Sanitary, Electric, Fence, Property)"
          onClick={() => edit("Load AEC starter line styles", (list) => mergeStarterLineStyleSets(list), "AEC Utilities & Site")}
        >
          Load AEC Starters
        </button>
      </div>

      {creatingSet && (
        <NewNameForm
          placeholder="My line styles"
          testid="pal-new-linestyle-set"
          onDone={(name) => {
            edit("New line-style set", (list) => createLineStyleSet(list, name), name);
            setCreatingSet(false);
          }}
        />
      )}

      <p className="pnl-sub">Built in ({LINE_STYLES.length}) — read-only</p>
      {/* ⚠⚠ Its OWN testid, and the probe needed it: `.pal-invrow` is now the
          row class for built-ins AND for authored styles, so a count scoped to
          the section counted nine where it meant eight. An instrument that
          cannot tell the two apart is one that reports a custom style as a
          built-in. Found by the probe going red, not by reading. */}
      <ul className="pal-inv" role="list" data-testid="pal-ls-builtin">
        {LINE_STYLE_OPTS.map((o) => (
          <li className="pal-invrow" key={o.value}>
            <svg className="pal-preview" viewBox="0 0 64 12" aria-hidden="true">
              {/* ⚠ `namedDash` — the SAME function the canvas and the exporter
                  read. A hand-copied array here would be a third table. */}
              <line
                x1="2"
                y1="6"
                x2="62"
                y2="6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray={(namedDash(o.value) ?? []).join(" ") || undefined}
              />
            </svg>
            <span className="pal-invlabel">{o.label}</span>
          </li>
        ))}
      </ul>

      {sets.map((set) => (
        <div className="pal-subset" key={set.id} data-testid={`pal-ls-set-${set.id}`}>
          <SetHead
            name={set.name}
            count={set.styles.length}
            onRename={(n) => edit("Rename line-style set", (list) => renameLineStyleSet(list, set.id, n), n)}
            onDelete={() => edit("Delete line-style set", (list) => deleteLineStyleSet(list, set.id), set.name)}
          >
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid={`pal-new-linestyle-${set.id}`}
              onClick={() => setCreatingIn(set.id)}
            >
              New style
            </button>
          </SetHead>

          {creatingIn === set.id && (
            <NewNameForm
              placeholder="My style"
              testid="pal-new-linestyle"
              onDone={(name) => {
                edit("New line style", (list) => addLineStyle(list, set.id, name), name);
                setCreatingIn(null);
              }}
            />
          )}

          {set.styles.length === 0 && <p className="pnl-note">Empty — use <strong>New style</strong> to author one.</p>}

          <ul className="pal-inv" role="list">
            {set.styles.map((st) => (
              <li className="pal-style" key={st.id} data-testid={`pal-ls-${st.id}`}>
                <div className="pal-invrow">
                  <CustomLinePreview style={st} />
                  <span className="pal-invlabel">{st.name}</span>
                  <span className="pnl-grow" />
                  {onApply && (
                    <button
                      type="button"
                      className="pnl-btn pnl-btn--sm"
                      data-testid={`pal-ls-apply-${st.id}`}
                      title={`Apply “${st.name}” to selection or tool default`}
                      onClick={() => onApply(st)}
                    >
                      Apply
                    </button>
                  )}
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    aria-expanded={open === st.id}
                    data-testid={`pal-ls-edit-${st.id}`}
                    onClick={() => setOpen(open === st.id ? null : st.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm danger"
                    onClick={() => edit("Delete line style", (list) => deleteLineStyle(list, set.id, st.id), st.name)}
                  >
                    Delete
                  </button>
                </div>

                {open === st.id && (
                  <div className="pal-els">
                    <div className="pnl-btnrow">
                      <Field
                        value={st.name}
                        label="Style name"
                        width={110}
                        onCommit={(t) => {
                          edit("Rename line style", (list) => renameLineStyle(list, set.id, st.id, t), t);
                          return t.trim().length > 0;
                        }}
                      />
                      {(["line", "text", "vector"] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          className="pnl-btn pnl-btn--sm"
                          data-testid={`pal-ls-add-${k}`}
                          title={`Add ${k} element`}
                          onClick={() => edit(`Add ${k} element`, (list) => addElement(list, set.id, st.id, k), st.name)}
                        >
                          + {k}
                        </button>
                      ))}
                    </div>
                    {st.elements.map((el) => (
                      <ElementRow
                        key={el.id}
                        el={el}
                        onPatch={(patch, label) => {
                          if (normalizeElement({ ...el, ...patch }) === null) return false;
                          edit(label, (list) => editElement(list, set.id, st.id, el.id, patch), st.name);
                          return true;
                        }}
                        onRemove={() => edit("Remove element", (list) => removeElement(list, set.id, st.id, el.id), st.name)}
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {/* §725's last clause, built 2026-10-02 — where the styles go, and that a markup keeps its own copy. */}
      <p className="pnl-note" data-testid="pal-ls-use">
        Custom styles appear in the <strong>Style</strong> picker and copy into each markup.
      </p>
    </section>
  );
}

/**
 * One element's fields.
 *
 * ⚠ `onPatch` returns whether the patch was TAKEN, and it asks
 * `normalizeElement` — the same validator the store's mutator asks. Two
 * validators would be two instruments pointed the same way right up until they
 * disagreed, and the one that disagreed would be the invisible one.
 */
function ElementRow({
  el,
  onPatch,
  onRemove,
}: {
  el: LineStyleElement;
  onPatch: (patch: Record<string, unknown>, label: string) => boolean;
  onRemove: () => void;
}) {
  const num = (text: string, key: string, label: string) => {
    const n = strictNumber(text);
    return n === null ? false : onPatch({ [key]: n }, label);
  };
  return (
    <div className="pal-el" data-testid={`pal-el-${el.id}`}>
      <span className="pal-elkind">{el.kind}</span>
      {el.kind === "line" && (
        <>
          <Field
            value={el.dash.join(" ")}
            caption="dash"
            label="Dash pattern, in points — empty is solid"
            testid={`pal-el-dash-${el.id}`}
            width={72}
            onCommit={(t) => {
              const d = parseNumberList(t, 0, 1000, 16);
              return d === null ? false : onPatch({ dash: d }, "Dash pattern");
            }}
          />
          <Field value={String(el.width)} caption="w" label="Line width (pt)" width={40} onCommit={(t) => num(t, "width", "Line width")} />
        </>
      )}
      {el.kind === "text" && (
        <>
          <Field
            value={el.text}
            caption="txt"
            label="Text"
            width={54}
            onCommit={(t) => onPatch({ text: t }, "Element text")}
          />
          <Field value={String(el.size)} caption="sz" label="Text size (pt)" width={40} onCommit={(t) => num(t, "size", "Text size")} />
          <Field value={String(el.interval)} caption="step" label="Repeat interval (pt)" width={40} onCommit={(t) => num(t, "interval", "Repeat interval")} />
        </>
      )}
      {el.kind === "vector" && (
        <>
          <Field
            value={el.points.map(([x, y]) => `${x},${y}`).join(" ")}
            caption="pts"
            label="Points (x,y pairs, e.g. 0,0 4,4)"
            width={100}
            onCommit={(t) => {
              const flat = parseNumberList(t, -1000, 1000, 64);
              if (flat === null || flat.length < 4 || flat.length % 2 !== 0) return false;
              const pts: [number, number][] = [];
              for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
              return onPatch({ points: pts }, "Vector points");
            }}
          />
          <Field value={String(el.interval)} caption="step" label="Repeat interval (pt)" width={40} onCommit={(t) => num(t, "interval", "Repeat interval")} />
        </>
      )}
      <Field value={String(el.offset)} caption="off" label="Offset across line (pt)" width={40} onCommit={(t) => num(t, "offset", "Element offset")} />
      <button type="button" className="pnl-btn pnl-btn--sm" aria-label={`Remove the ${el.kind} element`} onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

/**
 * A custom style's preview, drawn from {@link lineStylePreview}.
 *
 * ⚠⚠ The projection is the engine's, not this component's. `scene/hatch.ts`
 * states the rule — *"one geometry, two renderers"* — and records the drift
 * happening anyway in the same commit as the warning. A preview that placed its
 * own marks would be a second table of the same numbers in the one surface whose
 * whole job is to show what the style looks like.
 */
function CustomLinePreview({ style }: { style: CustomLineStyle }) {
  const W = 64;
  const H = 16;
  const { strokes, marks } = lineStylePreview(style, W, 24);
  const mid = H / 2;
  return (
    <svg className="pal-preview" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {strokes.map((s, i) => (
        <line
          key={i}
          x1="1"
          y1={mid + s.offset}
          x2={W - 1}
          y2={mid + s.offset}
          stroke="currentColor"
          strokeWidth={s.width}
          strokeDasharray={s.dash.join(" ") || undefined}
        />
      ))}
      {marks.map((m, i) =>
        m.text !== undefined ? (
          <text key={i} x={m.at} y={mid + m.offset + (m.size ?? 6) / 3} fontSize={m.size} fill="currentColor" textAnchor="middle">
            {m.text}
          </text>
        ) : (
          <polyline
            key={i}
            points={(m.points ?? []).map(([x, y]) => `${m.at + x},${mid + m.offset + y}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
          />
        ),
      )}
    </svg>
  );
}
