import { revealOnPage } from "../viewport/revealOnPage";
import { markupBounds, type FlagMarkup } from "../scene/markup";
import { FLAG_ACTION_DEFERRED, type FlagAction, type FlagView } from "./flags";
import { placeByName } from "../links/links";
import { placesOf } from "../../state/linksStore";
import { spaceByName, spaceBounds } from "../spaces/spaces";
import { spacesOf } from "../../state/spacesStore";

/**
 * Run a flag's Action (Feature_list.md §1614-1641).
 *
 * A LINKED flag's action is fixed and not editable: jump to the markup's own
 * location on the sheet (§1615). An UNLINKED flag runs whichever of the six
 * actions it carries (§1619-1639) — all six resolve, including Places and
 * Spaces. ⚠ This used to say those two needed unbuilt subsystems; both shipped,
 * `FLAG_ACTION_DEFERRED` is empty, and an unresolvable NAME (a renamed Place)
 * is reported as such rather than silently doing nothing. Corrected 2026-08-05.
 *
 * Returns an error message to show the user, or null on success.
 */
export function runFlagAction(
  docId: string,
  view: FlagView,
  markup: FlagMarkup | undefined,
  deps: { openFile: (path: string, page?: number) => void; openExternal?: (url: string) => void },
): string | null {
  return runAction(docId, view.action, { markup, fallbackPage: view.page, ...deps });
}

/**
 * Run an action, whatever owns it.
 *
 * Flags own one; so do hyperlinks (Feature_list §1738 "Edit Action" is the same
 * dialog). Keeping ONE runner means a hyperlink and a flag pointing at the same
 * Place behave identically — including the failure messages, which is what makes
 * a renamed Place diagnosable rather than mysterious.
 */
export function runAction(
  docId: string,
  action: FlagAction,
  deps: {
    openFile: (path: string, page?: number) => void;
    /**
     * Open a URL outside the app.
     *
     * ## ⚠⚠⚠ WHY THIS IS INJECTED RATHER THAN `window.open`
     *
     * This branch WAS a bare `window.open(url, "_blank")`, with a comment saying
     * it *"opens in the OS browser (desktop) / a new tab (web)"*. **On macOS it
     * does neither** — a Tauri WKWebView refuses a scripted `window.open`, so
     * clicking a link in a PDF did nothing, and the app said nothing either.
     * Reported by the owner, 2026-09-08, on macOS.
     *
     * ⚠ The app already had the right path and this file did not use it:
     * `redlineHost.openExternal` invokes `license_open_external` on the desktop
     * and falls back to `window.open` only in the browser — the same route
     * `Help ▸ Documentation…` takes.
     *
     * ⚠ Injected, not imported, for the reason `openFile` is: this module is
     * engine code with no host, and `runFlagAction.test.ts` drives every action
     * kind without one. A default is deliberately NOT provided — a silent
     * fallback to `window.open` is the defect, and a caller that forgets should
     * get a message rather than a no-op.
     */
    openExternal?: (url: string) => void;
    markup?: FlagMarkup;
    /** Page to use when an action names none — the owner's own page. */
    fallbackPage?: number;
  },
): string | null {
  const markup = deps.markup;
  const ownPage = deps.fallbackPage ?? 0;

  switch (action.kind) {
    case "location": {
      if (!markup) return "This flag's markup is gone.";
      const b = markupBounds(markup);
      // Centre rather than zoom-to-fit: a flag tab is tiny, so fitting it would
      // slam the view to maximum zoom.
      revealOnPage({ docId, page: markup.page, rect: b, mode: "center" });
      return null;
    }
    case "jumpPage": {
      const page = action.page ?? ownPage;
      revealOnPage({ docId, page, mode: zoomMode(action.zoom) });
      return null;
    }
    case "snapshot": {
      if (!action.rect) return "This Snapshot View has no rectangle set — use Get Rectangle in the Action dialog.";
      const page = action.page ?? ownPage;
      revealOnPage({ docId, page, rect: action.rect, mode: "fit" });
      return null;
    }
    case "jumpPlace": {
      // Places join by NAME (§1725), so a moved Place still resolves and a
      // renamed one reports honestly instead of jumping somewhere wrong.
      const place = placeByName(placesOf(docId).places, action.place);
      if (!place) {
        return action.place
          ? `No Place named “${action.place}” — it may have been renamed.`
          : "This action has no Place set.";
      }
      revealOnPage({
        docId,
        page: place.page,
        rect: { minX: place.x - 1, minY: place.y - 1, maxX: place.x + 1, maxY: place.y + 1 },
        mode: "center",
      });
      return null;
    }
    case "jumpSpace": {
      const space = spaceByName(spacesOf(docId).spaces, action.space);
      // A deleted Space converts the action to a Snapshot View (§1634), so
      // reaching here with an unresolvable name means it was renamed, not deleted.
      if (!space) {
        return action.space
          ? `No Space named “${action.space}” — it may have been renamed.`
          : "This action has no Space set.";
      }
      revealOnPage({ docId, page: space.page, rect: spaceBounds(space), mode: "fit" });
      return null;
    }
    case "hyperlink": {
      if (!action.url) return "This flag has no URL set.";
      /**
       * ⚠⚠ Deliberately NOT an in-app WebTab — that subsystem doesn't exist —
       * and deliberately NOT `window.open`, which is what this used to be and
       * which a macOS WKWebView refuses.
       */
      if (!deps.openExternal) return "This build cannot open external links.";
      deps.openExternal(action.url);
      return null;
    }
    case "openFile": {
      if (!action.path) return "This flag has no file set.";
      deps.openFile(action.path, action.page);
      return null;
    }
    default:
      return FLAG_ACTION_DEFERRED[action.kind] ?? "This action isn't supported.";
  }
}

/** Map a flag's Scale setting onto the viewport's navigation modes. */
function zoomMode(z: FlagAction["zoom"]): "fitPage" | "fitWidth" | "actualSize" | "inherit" {
  switch (z) {
    case "fitWidth":
      return "fitWidth";
    case "actualSize":
      return "actualSize";
    case "fitPage":
      return "fitPage";
    default:
      return "inherit";
  }
}
