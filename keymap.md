# Amalgative Redline — Canonical Keymap

> **Single source of truth for keyboard shortcuts.** Tools bind to these via the
> central conductor; the settings engine may override per-user (see Feature_list
> "customise shortcuts"). Derived from `Feature_list.md` with collisions fixed.
> `△` = changed from / added to the Feature_list draft, with reason.

## Modifier philosophy

| Modifier | Purpose |
|---|---|
| **bare letter** | activate a draw / measure tool |
| **Ctrl** (Linux/Win) · **Cmd** (macOS) | edit + file operations (undo, copy, save…) |
| **Alt** (Linux/Win) · **Ctrl** (macOS) | viewport navigation (zoom, pan) |
| **Shift + letter** | measure tools (keeps them off the bare-letter draw keys) |
| **Esc** | return to Select/Pointer, deselect |

This split is exactly the intent in `Feature_list.md` (nav on Alt/Ctrl, edit on
Ctrl/Cmd) — made consistent and de-collided.

## Viewport / navigation

| Action | Linux / Windows | macOS | Notes |
|---|---|---|---|
| Pan tool | `H` | `H` | bare key (hand); also `Space`-drag / mid-mouse for quick-pan |
| Zoom tool | `Z` | `Z` | bare key; click = zoom in, `Alt`-click = zoom out |
| Text Select tool | `K` | `K` | select + copy underlying PDF text |
| Zoom in / out | `Ctrl+=` / `Ctrl+-` | `Cmd+=` / `Cmd+-` | △ added (discrete) |
| Fit page / reset | `Ctrl+0` | `Cmd+0` | △ added |
| Quick-pan (hold) | `Space`-drag | `Space`-drag | △ added (also mid-mouse drag) |

## Edit · clipboard · history

| Action | Linux / Windows | macOS | Notes |
|---|---|---|---|
| Undo | `Ctrl+Z` | `Cmd+Z` | from draft |
| Redo | `Ctrl+Shift+Z` (also `Ctrl+Y`) | `Cmd+Shift+Z` | **△ draft had `Ctrl+X` = Cut collision** |
| Cut | `Ctrl+X` | `Cmd+X` | △ added (freed from redo) |
| Copy | `Ctrl+C` | `Cmd+C` | from draft |
| Paste | `Ctrl+V` | `Cmd+V` | from draft |
| Delete | `Del` / `Backspace` | `Del` / `Backspace` | △ added |
| Select all | `Ctrl+A` | `Cmd+A` | △ added |
| Deselect | `Ctrl+Shift+A` (also `Esc`, `Ctrl+D` fallback) | `Cmd+Shift+A` | △ added |
| Select / Pointer | `Esc` (also `V`) | `Esc` (also `V`) | △ added (was missing; essential) |
| Ortho Track (`OTRACK`) | `F11` | `F11` | △ added — align with edges of adjacent objects |

## File

| Action | Linux / Windows | macOS | Notes |
|---|---|---|---|
| Open | `Ctrl+O` | `Cmd+O` | △ added |
| Save | `Ctrl+S` | `Cmd+S` | △ added |
| Import | `Ctrl+Shift+I` | `Cmd+Shift+I` | △ added |
| Export | `Ctrl+Shift+E` | `Cmd+Shift+E` | △ added |
| Print | `Ctrl+P` | `Cmd+P` | from draft |
| Close Current Document | `Ctrl+W` | `Cmd+W` | △ added |
| Close All Documents | `Ctrl+Shift+W` | `Cmd+Shift+W` | △ added |

## Draw tools (bare letter)

| Tool | Key | Notes |
|---|---|---|
| Line | `L` | |
| Arrow | `A` | |
| Rectangle | `R` | |
| Ellipse | `E` | |
| Circle | `C` | |
| Polyline | `P` | **△ draft assigned `P` and `N` both to polyline** |
| Polygon | `Shift+G` | △ reassigned so bare `G` opens Capture |
| Capture | `G` | △ added |
| Lasso | `Shift+V` | △ added |
| Loupe | `W` | △ added |
| Eraser | `X` | △ added |
| Callout | `C` | △ added |
| Note | `O` | △ added |
| Redaction | `Shift+X` | △ added |
| Image | `I` | △ added |
| Signature | `Shift+S` | △ added |
| Arc | `Shift+R` | △ added |
| Dimension | `D` | △ added |
| Polygon Cutout | `Shift+E` | △ added |
| Dynamic Fill | `F` | △ added |
| Arch | `H` | |
| Pen | `N` | △ reassigned (draft's duplicate polyline key; pen had none) |
| Text | `T` | △ elevated to `T` (standard); see triangle |
| Triangle | `Shift+T` | △ moved off `T` (text wins the bare key) |
| Measurement ticks | — | △ a style toggle on measure tools, not its own tool key |

## Measure tools (`Shift +`)

| Tool | Key | Notes |
|---|---|---|
| Length | `Shift+L` | |
| Area | `Shift+A` | |
| Perimeter | `Shift+P` | △ resolves the old Perimeter/Polygon `Shift+P` clash — bare `P` = polyline, `G` = polygon |
| Count | `Shift+C` | |
| Multi-Length | `Shift+M` | △ running length of an open chain |
| Length Dimension | `Shift+D` | arch dimension line w/ witness lines + arrowheads |
| Volume | `Shift+V` | |
| Diameter / Radius / Angle | menu | lower-frequency; menu until demand |
| Smart measure / area / count | menu | AI/CV assisted; menu |
| Set scale (calibrate) | menu | |
| Set origin | menu | |

## Annotation & other (menu / TBD)

Keynote `K` (△ proposed). Revision bubble, section mark, elevation mark,
stamps, mirror, flip, rotate, attach, capture, combine — **menu-driven
for now**, keys assigned when the tool lands in its phase. Add here as decided so
this file stays the one source of truth.

**Callout** (live): text box + leader arrow(s). Toolbar/menu-driven (Annotate
group), no bare key yet. Two clicks — arrow tip, then box location — then type.
Alt-click a selected callout leader (or arrow) inserts a bend; drag the box's
"+ Leader" button in the properties bar to add another leader branch.

## Known open items
- `Ctrl+Y` as a secondary Redo on Win/Linux only (macOS convention omits it).
- Confirm `V` vs `Esc`-only for the pointer tool once selection UX is built.
