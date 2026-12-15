import { useCallback, useState, type MouseEvent, type ReactNode } from "react";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { conductor } from "../../engine/conductor/conductor";

/**
 * The one way a panel's EMPTY SURFACE gets a right-click menu.
 *
 * ⚠⚠ **The row sweep (2026-08-04) fixed half of this.** Every listing panel got
 * a menu on its ROWS; nothing was ever wired to the space around them. Before
 * `nativeContextMenu.ts` that gap showed as WebKit's own back/forward/stop/reload
 * menu; since the suppressor landed it shows as *nothing at all*, which is
 * correct and is not an answer — a panel whose list is EMPTY has no row to
 * right-click, so on exactly the documents where "Add a Space" is the thing you
 * want, the menu that offers it is unreachable.
 *
 * ⚠⚠ **Ported in SHAPE from Draft's `src/ui/panels/panelMenu.tsx`**, which the owner
 * released to this repo ("if you get to them before I do, take them"). Draft's
 * one load-bearing rule is that **every item is a registry command, never a
 * callback**, because a menu built from closures is a set of executable actions
 * with no id — untypeable, unbindable, invisible to anything driving the app.
 *
 * ⚠ **That rule does not port verbatim, and pretending it did would be worse
 * than porting it honestly.** Draft has ONE registry: every menu-bar entry, ribbon
 * button and alias resolves through it. This repo has two seams and they are not
 * the same thing:
 *
 *  - the **conductor** (`engine/conductor`), which is the ROADMAP convention's
 *    rule 5 — *"route through the conductor, never `new SomeCommand()` inline"* —
 *    and is a schema-validated surface shared with the AI gateway, the Action
 *    Wizard and MCP. It has an id, a title and a JSON Schema. It is the direct
 *    analogue of Draft's registry and {@link actionItem} is the way to reach it.
 *  - the panel's **own handlers**, which is what every row menu here already uses
 *    ("each menu calls the SAME handlers its buttons call"). `Rename…` opens a
 *    prompt; `Attach…` opens a file dialog. These are UI affordances, not
 *    scriptable capabilities, and registering ~40 of them as conductor actions to
 *    satisfy a rule would enlarge the MCP tool surface — the thing `npm run
 *    surface` exists to hold still before Freeze — for no caller's benefit.
 *
 * So: {@link actionItem} where a conductor action exists, and {@link uiItem}
 * where one genuinely should not, with the reason written at the call site.
 * `uiItem`'s `why` is required for the same purpose as Draft's — making the
 * caller write it down is what stops it becoming the easy way to avoid the rule.
 */

export interface PanelMenuAnchor {
  readonly x: number;
  readonly y: number;
}

/**
 * Open-at-cursor state for a panel's background menu.
 *
 * ⚠⚠ **`defaultPrevented` is the whole reason a row menu and a background menu
 * can coexist.** `contextmenu` bubbles, so a right-click on a row reaches the
 * row's handler and then the body's. Without a guard both menus open and the
 * second paints over the first. The guard is not a new invariant: every row
 * opener in this repo calls `preventDefault()`, and `contextMenus.test.ts` has
 * asserted exactly that ("every row menu is opened from a preventDefault'd
 * onContextMenu") since the row sweep — so a row that answers a right-click is
 * already, and provably, distinguishable from empty space.
 *
 * ⚠ Checking `e.target` against a row class would have been the obvious
 * alternative and is worse: it re-derives per panel what the row handlers
 * already state, and it silently stops working the first time a panel renames a
 * class.
 *
 * ⚠ The global suppressor runs at the DOCUMENT in the bubble phase — after this
 * — so it cannot be what set `defaultPrevented` here.
 */
export function opensBackgroundMenu(e: { defaultPrevented: boolean }): boolean {
  return !e.defaultPrevented;
}

/**
 * Open-at-cursor state for a panel's background menu.
 *
 * ⚠ `preventDefault` is called HERE rather than left to each panel. The global
 * suppressor already stops the native menu, so a panel that forgot it would not
 * show back/forward any more — it would do nothing visible at all, which is a
 * much quieter way to get it wrong.
 */
export function usePanelMenu(): {
  anchor: PanelMenuAnchor | null;
  open: (e: MouseEvent) => void;
  close: () => void;
} {
  const [anchor, setAnchor] = useState<PanelMenuAnchor | null>(null);
  const open = useCallback((e: MouseEvent) => {
    if (!opensBackgroundMenu(e)) return;
    e.preventDefault();
    setAnchor({ x: e.clientX, y: e.clientY });
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  return { anchor, open, close };
}

export interface PanelItemOpts {
  /** Overrides the conductor action's own title. */
  label?: ReactNode;
  disabled?: boolean;
  /** Hover text — and, on a disabled row, the reason it is disabled. */
  title?: string;
  separatorBefore?: boolean;
}

/**
 * A menu item that DISPATCHES A CONDUCTOR ACTION.
 *
 * `params` may be a thunk, for the items that have to ask the user something
 * first (a layer's name, a file to insert). Returning `null` from it cancels the
 * dispatch, so a dismissed prompt does not run the action with a junk value.
 *
 * ⚠ An action that does not resolve produces a DISABLED row naming the id rather
 * than being dropped. A menu that quietly gets shorter when an action is renamed
 * is a menu nobody notices losing an entry; `panelMenu.test.ts` asserts every id
 * these panels name is real, so the disabled row should never be seen — it is
 * there so that if it ever is, it says what broke.
 */
export function actionItem(
  name: string,
  params: Record<string, unknown> | (() => Record<string, unknown> | null | Promise<Record<string, unknown> | null>) = {},
  opts: PanelItemOpts = {},
): ContextMenuItem {
  const sep = opts.separatorBefore ? { separatorBefore: true } : {};
  if (!conductor.has(name)) {
    return {
      label: `${typeof opts.label === "string" ? opts.label : name} — missing action "${name}"`,
      onClick: () => {},
      disabled: true,
      title: `No conductor action is registered under "${name}".`,
      ...sep,
    };
  }
  return {
    label: opts.label ?? conductor.list().find((a) => a.name === name)?.title ?? name,
    onClick: () => {
      if (typeof params !== "function") {
        void conductor.dispatch(name, params);
        return;
      }
      const res = params();
      if (res && typeof (res as Promise<unknown>).then === "function") {
        void (res as Promise<Record<string, unknown> | null>).then((p) => {
          if (p !== null) void conductor.dispatch(name, p);
        });
      } else if (res !== null) {
        void conductor.dispatch(name, res as Record<string, unknown>);
      }
    },
    ...(opts.disabled ? { disabled: true } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...sep,
  };
}

/**
 * A menu item that is NOT a conductor action, for the ones that genuinely are not.
 *
 * ⚠ `why` is required and is not decoration. Every use of this is an exception
 * to convention rule 5, and the exception is usually right — a rename prompt or
 * a file dialog is a UI affordance, not a scriptable capability. Making the
 * caller name the reason at the call site is what keeps it from becoming the
 * default. It is deliberately not rendered anywhere: it is for the reader of the
 * panel, and `panelMenu.test.ts` checks it is a sentence rather than a shrug.
 */
export function uiItem(
  label: ReactNode,
  why: string,
  onClick: () => void,
  opts: Omit<PanelItemOpts, "label"> = {},
): ContextMenuItem {
  void why;
  return {
    label,
    onClick,
    ...(opts.disabled ? { disabled: true } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.separatorBefore ? { separatorBefore: true } : {}),
  };
}

/** Renders the background menu when it is open, and nothing when it is not. */
export function PanelMenu({
  anchor,
  items,
  onClose,
}: {
  anchor: PanelMenuAnchor | null;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  if (!anchor) return null;
  return <ContextMenu x={anchor.x} y={anchor.y} items={items} onClose={onClose} />;
}
