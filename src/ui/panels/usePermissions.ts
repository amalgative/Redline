import { useEffect, useState } from "react";
import { docRegistry } from "../../engine/documents/registry";
import {
  ALL_ALLOWED,
  isAllowed,
  refusalReason,
  restrictions,
  type Capability,
  type Permissions,
} from "../../engine/security/permissions";

/**
 * The open document's `/P` permissions, for the UI (§H7 Phase 2).
 *
 * §H7.2 is emphatic about the half this serves: *"Grey the controls with a
 * stated reason ('the author disallowed copying'), never silently no-op."* A
 * disabled control with no explanation is very nearly as bad as one that
 * silently does nothing — the user cannot tell a restriction from a bug.
 *
 * ⚠ **Optimistic while loading, and that is deliberate.** `getPermissions` is
 * async, so there is a frame before the answer arrives. Defaulting to
 * "restricted" would grey every control on every document for that frame,
 * which reads as a broken app; defaulting to ALL_ALLOWED means the worst case
 * is a control that is briefly enabled on a restricted document, and pressing
 * it hits the engine-level `assertAllowed` anyway. **The UI is the courtesy;
 * the engine is the enforcement.** Never the other way round.
 */
export interface DocPermissions {
  permissions: Permissions;
  /** Honours Table 22's second doors — use this, not the raw bit. */
  allows: (cap: Capability) => boolean;
  /** The sentence to show on a disabled control, or `undefined` when allowed. */
  reasonFor: (cap: Capability) => string | undefined;
  denied: Capability[];
  /** False until the real answer has arrived (see the note above). */
  loaded: boolean;
}

export function usePermissions(docId: string | null): DocPermissions {
  const [permissions, setPermissions] = useState<Permissions>({ ...ALL_ALLOWED });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    if (!docId) {
      setPermissions({ ...ALL_ALLOWED });
      return;
    }
    const rt = docRegistry.get(docId);
    if (!rt) {
      setPermissions({ ...ALL_ALLOWED });
      return;
    }
    void rt.renderer
      .getPermissions()
      .then((p) => {
        // ⚠ The document can change while this is in flight; a late answer for
        // the previous one would grey the wrong sheet's controls.
        if (!cancelled) {
          setPermissions(p);
          setLoaded(true);
        }
      })
      /*
       * ⚠⚠ **`loaded` STAYS FALSE HERE, AND THAT IS THE WHOLE POINT.** It used
       * to be set true, and `loaded` has exactly one documented meaning — "the
       * real answer has arrived". On this path it never did.
       *
       * ⚠ It is not a cosmetic lie. `loaded` gates exactly two lines in
       * `FileProperties.tsx`, and the second reads **"The author placed no
       * restrictions on this document."** So a document whose permission read
       * FAILED asserted, as fact, that it was unrestricted — the app stating the
       * opposite of "I could not find out". §H7.2 is emphatic that a restriction
       * must be stated and never silent; inventing its ABSENCE is worse.
       *
       * ⚠ Leaving it false costs nothing measurable: `loaded` has no other
       * consumer — no spinner, no disabled control, nothing that waits on it —
       * so both of those lines simply render nothing and the panel says nothing
       * about restrictions, which is the honest answer.
       *
       * ⚠ ALL_ALLOWED is still the fallback, deliberately and unchanged: see the
       * header. The UI is the courtesy, the engine is the enforcement, and
       * `assertAllowed` still refuses the action.
       *
       * Found by the undriven-branch coverage sweep (2026-08-29) — this catch is
       * executed by no probe and no unit test.
       */
      .catch(() => {
        if (!cancelled) {
          setPermissions({ ...ALL_ALLOWED });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [docId]);

  return {
    permissions,
    allows: (cap) => isAllowed(permissions, cap),
    reasonFor: (cap) => (isAllowed(permissions, cap) ? undefined : refusalReason(cap)),
    denied: restrictions(permissions),
    loaded,
  };
}
