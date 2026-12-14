import { useRef, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { newId } from "../../engine/scene/markup";
import { strokesToPng, type SavedSignature, type Stroke } from "../../engine/signature/signatureImage";

/**
 * "My signatures" — make one, keep it, stamp it. The Fill & Sign half of §H2.
 *
 * ## ⚠⚠⚠ A PICTURE, AND THE PANEL SAYS SO OUT LOUD
 *
 * This makes an IMAGE of a signature and places it as an image markup. It proves
 * nothing about who placed it and is not a digital signature. The panel this
 * sits in is otherwise about things that ARE cryptographic or structural —
 * verifying real signatures, placing signature FIELDS, and (since 2026-09-08)
 * REALLY SIGNING with a certificate — so the sentence in the UI is not
 * decoration: without it, a user has every reason to assume they are the same
 * feature.
 *
 * ⚠⚠ **The confusion got WORSE when signing landed, not better.** Before, a
 * user who stamped a picture had not signed anything and neither had anybody
 * else. Now the real thing sits directly below, and the sentence has to point
 * at it rather than merely deny this one.
 *
 * ▶ Three ways in, because people mean different things by "my signature":
 * DRAW it (a trackpad or a pen), TYPE it (a name rendered in a script face), or
 * IMPORT a scan of a wet signature. All three end as the same PNG data URL, so
 * everything downstream — placing, exporting, baking — has one case to handle.
 */
export function MySignatures() {
  const signatures = useSettingsStore((s) => s.settings.signatures);
  const activeId = useSettingsStore((s) => s.settings.activeSignatureId);
  const [mode, setMode] = useState<"none" | "draw" | "type">("none");
  const [typed, setTyped] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const save = (sig: SavedSignature) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatures: [...st.signatures, sig],
      // ⚠ A signature you just made is the one you want to stamp. Leaving the
      // old one active means the next click places the wrong name.
      activeSignatureId: sig.id,
    }));

  const remove = (id: string) =>
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatures: st.signatures.filter((s) => s.id !== id),
      activeSignatureId: st.activeSignatureId === id ? "" : st.activeSignatureId,
    }));

  const setActive = (id: string) =>
    useSettingsStore.getState().update((st) => ({ ...st, activeSignatureId: id }));

  /** Arm the Signature tool so the next click on the sheet places it. */
  const armTool = (id: string) => {
    setActive(id);
    useSceneStore.getState().setActiveTool("signature");
  };

  /** Type → PNG, in a script face at a size that keeps the strokes legible. */
  const saveTyped = () => {
    const text = typed.trim();
    if (!text) return;
    const canvas = document.createElement("canvas");
    const probe = canvas.getContext("2d");
    if (!probe) return;
    const font = '48px "Snell Roundhand", "Segoe Script", "Brush Script MT", cursive';
    probe.font = font;
    const m = probe.measureText(text);
    // ⚠ Measured, not assumed: a script face's ascenders and descenders run well
    // outside the em box, and a canvas sized to the font size alone clips them.
    const ascent = m.actualBoundingBoxAscent || 40;
    const descent = m.actualBoundingBoxDescent || 16;
    const pad = 8;
    canvas.width = Math.ceil(m.width) + pad * 2;
    canvas.height = Math.ceil(ascent + descent) + pad * 2;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.font = font;
    ctx.fillStyle = "#000000";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, pad, pad + ascent);
    save({ id: newId(), label: text, src: canvas.toDataURL("image/png"), w: canvas.width, h: canvas.height });
    setTyped("");
    setMode("none");
  };

  /** Import a scan. ⚠ Read as a data URL so the file itself is not depended on. */
  const onFile = (f: File | null) => {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      const src = String(r.result || "");
      if (!src.startsWith("data:image/")) return;
      const img = new Image();
      img.onload = () =>
        save({ id: newId(), label: f.name.replace(/\.[^.]+$/, ""), src, w: img.width, h: img.height });
      img.src = src;
    };
    r.readAsDataURL(f);
  };

  return (
    <div className="pnl-section">
      <h4>My signatures</h4>
      {/* ⚠⚠ Stated permanently, like the Redaction panel's "a mark covers"
          sentence, and for the same reason: the neighbouring features in THIS
          panel really are cryptographic, so the difference has to be said rather
          than inferred. */}
      <p className="pnl-note err">
        A placed signature is a <strong>picture</strong> — it is not a digital signature and proves
        nothing about who placed it. To sign with a certificate, use Sign… or Manage IDs… above.
      </p>

      {signatures.length === 0 && mode === "none" && (
        <p className="pnl-note">Nothing saved yet. Draw one, type one, or import a scan.</p>
      )}

      {signatures.map((s) => (
        <div className="frow" key={s.id}>
          <span className="act-reorder">
            <input
              type="radio"
              name="active-signature"
              checked={s.id === activeId}
              onChange={() => setActive(s.id)}
              aria-label={`Use ${s.label}`}
            />
            <img src={s.src} alt={s.label} style={{ height: 24, maxWidth: 160, objectFit: "contain" }} />
          </span>
          <span className="act-reorder">
            <button className="tool" onClick={() => armTool(s.id)} title="Then click on the sheet to place it">
              Place
            </button>
            <button className="act-move" aria-label={`Delete ${s.label}`} onClick={() => remove(s.id)}>
              ✕
            </button>
          </span>
        </div>
      ))}

      <div className="pnl-toolbar">
        <button className="tool" onClick={() => setMode(mode === "draw" ? "none" : "draw")}>
          Draw…
        </button>
        <button className="tool" onClick={() => setMode(mode === "type" ? "none" : "type")}>
          Type…
        </button>
        <button className="tool" onClick={() => fileRef.current?.click()}>
          Import…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          aria-label="Import a signature image"
          onChange={(e) => {
            onFile(e.target.files?.[0] ?? null);
            // ⚠ Cleared so importing the SAME file twice fires `change` again.
            e.target.value = "";
          }}
        />
      </div>

      {mode === "type" && (
        <div className="pnl-toolbar">
          <input
            type="text"
            autoFocus
            aria-label="Type your name"
            placeholder="Type your name…"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveTyped()}
          />
          <button className="tool" onClick={saveTyped} disabled={!typed.trim()}>
            Save
          </button>
        </div>
      )}

      {mode === "draw" && <DrawPad onSave={(sig) => (save(sig), setMode("none"))} />}
    </div>
  );
}

/**
 * The draw surface. ⚠ Pointer events, not mouse: a trackpad and a stylus are the
 * two ways anyone actually draws a signature, and `mousedown` reaches neither
 * with pressure or a pen id.
 */
function DrawPad({ onSave }: { onSave: (s: SavedSignature) => void }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef(false);

  const pt = (e: React.PointerEvent) => {
    const c = e.target as HTMLCanvasElement;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * c.width) / Math.max(r.width, 1),
      y: ((e.clientY - r.top) * c.height) / Math.max(r.height, 1),
    };
  };

  const paint = () => {
    const c = ref.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#000000";
    for (const s of strokes.current) {
      if (!s.length) continue;
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      for (let i = 1; i < s.length; i++) ctx.lineTo(s[i].x, s[i].y);
      ctx.stroke();
    }
  };

  return (
    <div>
      <canvas
        ref={ref}
        width={320}
        height={110}
        style={{ border: "1px solid var(--border)", background: "#fff", touchAction: "none", width: "100%" }}
        aria-label="Draw your signature"
        onPointerDown={(e) => {
          drawing.current = true;
          (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
          strokes.current.push([pt(e)]);
          paint();
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          strokes.current[strokes.current.length - 1]?.push(pt(e));
          paint();
        }}
        onPointerUp={() => (drawing.current = false)}
        onPointerLeave={() => (drawing.current = false)}
      />
      <div className="pnl-toolbar">
        <button
          className="tool"
          onClick={() => {
            strokes.current = [];
            paint();
          }}
        >
          Clear
        </button>
        <button
          className="btn"
          onClick={() => {
            const png = strokesToPng(strokes.current, {
              makeCanvas: (w, h) => {
                const c = document.createElement("canvas");
                c.width = w;
                c.height = h;
                return c;
              },
            });
            // ⚠ Nothing drawn → nothing saved. An empty signature would place an
            // invisible markup the user cannot find to delete.
            if (!png) return;
            onSave({ id: newId(), label: "Drawn", src: png.src, w: png.w, h: png.h });
          }}
        >
          Save signature
        </button>
      </div>
    </div>
  );
}
