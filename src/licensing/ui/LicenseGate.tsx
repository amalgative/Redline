// ⚠ VENDORED from amalgative-support/licence/src/ui/LicenseGate.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { LicenseHost } from "../core/host.ts";
import { hostActionFailed } from "../core/host.ts";
import { useFocusTrap } from "./focusTrap.ts";
import { firstRunSteps, daysUntilExpiry, shouldWarnToday, updateCheckMessage, releaseDateOf } from "../core/gate.ts";
import { makeAcceptance, withAcceptance } from "../core/acceptance.ts";
import { parseState, serialiseState } from "../core/state.ts";
import { EMPTY_STATE, isOpenLicence, type PersistedState, type Step, type UpdateOutcome } from "../core/types.ts";
import { EulaView } from "./EulaView.tsx";
import { formatDate, textOf } from "../core/text.ts";

/* ── the agreement step ───────────────────────────────────────────────────── */

function AgreementStep({
  host,
  onAccepted,
  languageChooser,
  titleId,
}: {
  host: LicenseHost;
  onAccepted: (n: string | null, e: string | null) => void;
  languageChooser?: React.ReactNode;
  /** The id the overlay is named by — whichever heading this step shows carries it. */
  titleId: string;
}) {
  const [read, setRead] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState(host.suggestedName() ?? "");
  const [email, setEmail] = useState("");
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const T = textOf(host);

  const save = () =>
    host.saveTextAs(`${host.eula.id}.md`, host.eula.markdown).catch(() => {
      /* the user cancelled the file dialog; nothing to report */
    });

  if (confirmingDecline) {
    return (
      <div className="lic-body lic-narrow">
        <h1 id={titleId}>{T.willClose(host.build.product)}</h1>
        <p>{T.declineBody(host.build.product)}</p>
        <p className="lic-quiet">{T.installAgainAnyTime}</p>
        <div className="lic-actions">
          <button className="lic-btn" onClick={() => setConfirmingDecline(false)}>
            {T.backToTheAgreement}
          </button>
          <button className="lic-btn lic-danger" onClick={() => void host.quit()}>
            {T.closeProduct(host.build.product)}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="lic-body">
      <header className="lic-head">
        {/*
          ⚠⚠ **THE ESCAPE HATCH, and it is here because of the ORDER things
          start in.** This gate wraps the whole application, so Settings — and
          the language chooser in it — are BEHIND it. Until 2026-08-28 a reader
          who did not read English met a legal agreement with no way to change
          the language before accepting it.

          ⚠ The application supplies the control; this module has no idea what
          languages exist. Redline and Sequence pass nothing and render nothing.
        */}
        {languageChooser && <div className="lic-lang">{languageChooser}</div>}
        <h1 id={titleId}>{host.build.product}</h1>
        <p className="lic-quiet">
          {T.agreementSubtitle({
            display: host.build.display,
            effectiveDate: host.eula.effectiveDate,
            releasedOn: releaseDateOf(host.build),
          })}
        </p>
      </header>

      {/*
        ⚠⚠ **The agreement is ENGLISH whatever the interface language, and this
        line says so.** Acceptance is recorded against the agreement's `sha256`,
        it is governed by Oregon law, and it carries no governing-language
        clause — so a translation of it would raise a question about which
        version binds. Decided 2026-08-28. The CHROME is translated so a
        reader knows what they are agreeing to and what their choices are.
      */}
      <p className="lic-quiet">{T.agreementIsEnglish}</p>

      <EulaView text={T} markdown={host.eula.markdown} onReachedEnd={() => setRead(true)} />

      <div className="lic-foot">
        <label className={`lic-agree${read ? "" : " lic-disabled"}`}>
          <input type="checkbox" checked={agreed} disabled={!read} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            {T.iHaveRead(host.build.product)}
            {read ? "" : T.scrollToEndFirst}
          </span>
        </label>

        {/*
          ⚠ Optional, and it must LOOK optional. `spec.md` §0.2: skipping is one
          click, no pre-ticked consent, no second confirmation. The fields exist
          so the record names a person and so an expiring build can be warned
          about — not to build a mailing list.
        */}
        <fieldset className="lic-who">
          <legend>{T.optionalLegend}</legend>
          <label>
            {T.nameLabel}
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <label>
            {T.emailLabel}
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </label>
          <p className="lic-quiet">{T.storedOnThisComputer(host.build.product)}</p>
        </fieldset>

        <div className="lic-actions">
          <button className="lic-btn lic-plain" onClick={save}>
            {T.saveACopy}
          </button>
          <span className="lic-spacer" />
          <button className="lic-btn" onClick={() => setConfirmingDecline(true)}>
            {T.decline}
          </button>
          <button className="lic-btn lic-primary" disabled={!agreed} onClick={() => onAccepted(name, email)}>
            {T.agreeAndContinue}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── §6's update check, shared by both surfaces ───────────────────────────── */

/**
 * Runs `host.checkForUpdate` and reports what happened, for the expiry screen
 * and the warning banner alike.
 *
 * ⚠ **Never rejects.** A host that throws is reported as `unavailable` rather
 * than tearing down the only screen an expired build can show — §6's point is
 * that a failed check must leave the way out intact.
 */
function useUpdateCheck(host: LicenseHost) {
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<UpdateOutcome | null>(null);

  const check = useCallback(() => {
    if (!host.checkForUpdate || checking) return;
    setChecking(true);
    setOutcome(null);
    void host
      .checkForUpdate()
      .then((r) => setOutcome(r))
      .catch((e: unknown) => setOutcome({ kind: "unavailable", reason: String(e) }))
      .finally(() => setChecking(false));
  }, [host, checking]);

  return { checking, outcome, check, offered: Boolean(host.checkForUpdate) };
}

/* ── the terminal expiry screen ───────────────────────────────────────────── */

/**
 * ⚠ **This screen is an UPDATE surface, not a dead end** (`updates.md` §6). A
 * tester who opens a build that expired last week is stuck inside the app that
 * will not run, so the way out has to be here.
 *
 * ⚠ The manual download URL is shown **whether or not** an update check
 * succeeds. If the control plane is down, or the beta programme has ended and
 * the endpoint is gone, a screen whose only route forward is a failed network
 * call is exactly the dead end the expiry was meant to prevent — turned on the
 * person who did the right thing.
 */
function ExpiredStep({ host, languageChooser, titleId }: { host: LicenseHost; languageChooser?: React.ReactNode; titleId: string }) {
  const downloadUrl = host.downloadUrl;
  const expired = host.build.expiresAtMs ?? 0;
  const update = useUpdateCheck(host);
  const T = textOf(host);
  const said = updateCheckMessage(update.outcome, update.checking, host.build.product, "expired", T);
  return (
    <div className="lic-body lic-narrow">
      {/* ⚠ Here too: an expired build is a dead end for anyone who cannot read
          the way out of it. */}
      {languageChooser && <div className="lic-lang">{languageChooser}</div>}
      <h1 id={titleId}>{T.expiredTitle}</h1>
      {/*
        ⚠ The date follows the INTERFACE language. It was pinned to `en-GB`,
        which is the one locale nobody chose — see `formatDate`.
      */}
      <p>
        {T.expiredBody({
          product: host.build.product,
          display: host.build.display,
          date: formatDate(expired, T),
        })}
      </p>
      <p>
        <strong>{T.workNotAffected}</strong> {T.workNotAffectedBody}
      </p>
      <div className="lic-actions lic-stack">
        {/*
          ⚠ §6 point 2 — the check is HERE, on the screen the stuck tester is
          looking at. It leads, because installing in place is the shortest way
          out; the manual URL below stays whatever it answers.
        */}
        {update.offered && (
          <button className="lic-btn lic-primary" onClick={update.check} disabled={update.checking}>
            {update.checking ? T.checking : T.checkForCurrentBuild}
          </button>
        )}
        {said && <p className="lic-quiet" role="status">{said}</p>}
        {/*
          ⚠⚠ ALWAYS RENDERED, never behind the check's result — `updates.md` §6
          point 3. If the feed is gone this is the only route left, and it must
          not be conditional on the thing that just failed.
        */}
        <button
          className={update.offered ? "lic-btn" : "lic-btn lic-primary"}
          onClick={() => void host.openExternal(downloadUrl).catch(hostActionFailed("Download the current build"))}
        >
          {T.downloadCurrentBuild}
        </button>
        <p className="lic-quiet">
          {T.orGoTo} <code>{downloadUrl}</code>
        </p>
        <button
          className="lic-btn lic-plain"
          onClick={() => void host.saveTextAs(`${host.eula.id}.md`, host.eula.markdown).catch(hostActionFailed("Save a copy of the agreement"))}
        >
          {T.saveAgreementCopy}
        </button>
        <button className="lic-btn" onClick={() => void host.quit()}>
          {T.quit}
        </button>
      </div>
    </div>
  );
}

/* ── the warning banner ───────────────────────────────────────────────────── */

function ExpiryBanner({ host, days, onDismiss }: { host: LicenseHost; days: number; onDismiss: () => void }) {
  const update = useUpdateCheck(host);
  const T = textOf(host);
  const said = updateCheckMessage(update.outcome, update.checking, host.build.product, "warning", T);
  return (
    <div className="lic-banner" role="status">
      {/*
        ⚠ ONE sentence rather than three fragments around a `<strong>`. The bold
        was on the count, which a language may need to put elsewhere — and
        `1 day` / `N days` is an English rule that cannot live in a template.
      */}
      <span>{T.expiresInDays(days, host.build.product)}</span>
      {said && <span className="lic-quiet">{said}</span>}
      {/*
        ⚠ §6: *"a one-click update"*. The banner is what stops anyone reaching
        the terminal screen at all, so the action belongs beside the warning
        rather than one menu away.
      */}
      {update.offered && (
        <button className="lic-btn lic-small lic-primary" onClick={update.check} disabled={update.checking}>
          {update.checking ? T.checking : T.updateNow}
        </button>
      )}
      <button className="lic-btn lic-small" onClick={onDismiss}>
        {T.dismiss}
      </button>
    </div>
  );
}

/* ── the gate ─────────────────────────────────────────────────────────────── */

export interface LicenseGateProps {
  readonly host: LicenseHost;
  readonly children: React.ReactNode;
  /**
   * ⚠⚠ A control the APPLICATION renders, placed on the agreement and expiry
   * screens. Optional: an application with one language passes nothing.
   *
   * ⚠ It is on the gate's PROPS rather than on `LicenseHost` because it is a
   * rendered node, and `core/host.ts` is a `.ts` file that deliberately knows
   * nothing about React.
   */
  readonly languageChooser?: React.ReactNode;
}

/**
 * Wraps the whole application. Renders `children` unchanged the moment there is
 * nothing to ask.
 *
 * ⚠⚠ **An OPEN product renders `children` on the FIRST render — no file read, no
 * empty frame, no overlay** (decided 2026-10-10: nothing at start-up; `spec.md` §6.7).
 * The beta gate below reads `license.json` before it can decide, and renders nothing
 * while it does; an open product has nothing to decide, so it never mounts that gate
 * and a `license.json` left by an earlier beta is neither read nor touched. §6.6's
 * "no visible delay" is then true by construction rather than by measurement.
 */
export function LicenseGate({ host, children, languageChooser }: LicenseGateProps) {
  if (isOpenLicence(host.eula)) return <>{children}</>;
  return (
    <AgreementGate host={host} languageChooser={languageChooser}>
      {children}
    </AgreementGate>
  );
}

/**
 * The beta gate: the agreement, the expiry screen and the warning banner.
 *
 * ⚠ **`loading` renders NOTHING, not a spinner.** This is one small file read on
 * the startup path; a spinner would flash on every launch of an accepted install
 * forever, which is a worse experience than the 3 ms it covers.
 */
function AgreementGate({ host, children, languageChooser }: LicenseGateProps) {
  const [state, setState] = useState<PersistedState | null>(null);

  const now = Date.now();

  useEffect(() => {
    let live = true;
    host
      .load()
      .then((raw) => live && setState(parseState(raw)))
      // A read failure is not "accepted" — fail to the gate, same as corrupt.
      .catch(() => live && setState(EMPTY_STATE));
    return () => {
      live = false;
    };
  }, [host]);

  const accept = useCallback(
    (name: string | null, email: string | null) => {
      const base = state ?? EMPTY_STATE;
      const next = withAcceptance(base, makeAcceptance(host.eula, host.build, { name, email }, Date.now()));
      setState(next);
      void host.save(serialiseState(next));
    },
    [host, state],
  );

  if (state === null) return null;

  const steps: Step[] = firstRunSteps(state, host.build, host.eula, now);

  if (steps[0] === "expired")
    return (
      <Shell>{(titleId) => <ExpiredStep host={host} languageChooser={languageChooser} titleId={titleId} />}</Shell>
    );
  if (steps[0] === "eula")
    return (
      <Shell>
        {(titleId) => <AgreementStep host={host} onAccepted={accept} languageChooser={languageChooser} titleId={titleId} />}
      </Shell>
    );

  const days = daysUntilExpiry(host.build, now);
  const warn = steps[0] === "expiry-warning" && days !== null && shouldWarnToday(state.lastWarnedMs ?? null, now);

  /**
   * ⚠ Dismissal is WRITTEN, so the once-per-day promise survives a restart.
   * Held only in component state it would be once per mount, which on a busy
   * day is every time the app opens.
   */
  const dismiss = () => {
    const next: PersistedState = { ...state, lastWarnedMs: Date.now() };
    setState(next);
    void host.save(serialiseState(next));
  };

  return (
    <>
      {warn && <ExpiryBanner host={host} days={days} onDismiss={dismiss} />}
      {children}
    </>
  );
}

/**
 * The overlay every blocking step is drawn in.
 *
 * ⚠⚠ **NAMED BY ITS STEP'S HEADING, and a real modal for the keyboard.** Until 2026-10-07 it was
 * `role="dialog"` with no name — a screen reader announced "dialog" and nothing more, on the first
 * thing a new tester meets — and nothing kept Tab inside it. Each step puts `titleId` on its own
 * `<h1>` (the product, "will close", "expired"), so the name follows the step on screen.
 * `useFocusTrap` moves focus in on open, keeps Tab and Shift+Tab inside, and hands focus back if the
 * gate closes while holding it.
 */
function Shell({ children }: { children: (titleId: string) => React.ReactNode }) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap(ref);
  return (
    <div ref={ref} className="lic-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="lic-card">{children(titleId)}</div>
    </div>
  );
}
