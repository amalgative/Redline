// ⚠ VENDORED from amalgative-support/licence/src/ui/HelpDialogs.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { openTextOf, reportTextOf, textOf } from "../core/text.ts";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { escapeClosesTop, stopsIn, useFocusTrap } from "./focusTrap.ts";
import type { LicenseHost, NoticesModule } from "../core/host.ts";
import { SUPPORT_EMAIL, KOFI_URL, githubIssueUrl, hostActionFailed, issueMailBody, issueMailSubject, reportItems } from "../core/host.ts";
import { acceptanceSummary } from "../core/acceptance.ts";
import { parseState } from "../core/state.ts";
import { aboutRows, documentFileName, licenceNameLine, releaseDateOf, type AboutRow } from "../core/gate.ts";
import { isOpenLicence } from "../core/types.ts";
import { EulaView } from "./EulaView.tsx";

/**
 * Which Help dialog. ⚠ `"eula"` is the product's governing DOCUMENT: the beta agreement, or —
 * for an open product — its licence (`spec.md` §6.7). The id is kept rather than renamed so no
 * application's menu wiring changes for a product that has not moved.
 */
export type HelpDialogKind = "eula" | "about" | "acknowledgements";
export type { Notice, NoticesModule } from "../core/host.ts";

/* ── reporting (decided 2026-10-10: both routes, email first) ─────────────── */

/**
 * The ways to report, in `reportItems` order — the two private emails, then GitHub with its public
 * warning BESIDE it (the button is `aria-describedby` the warning, so a screen reader reads it too).
 * ⚠ Rendered only for a product with a public repository: without one the About box is unchanged and
 * the two emails stay where the host's Help menu already puts them.
 */
function ReportSection({ host }: { host: LicenseHost }) {
  const R = reportTextOf(host);
  const noteId = useId();
  return (
    <div className="lic-report">
      <p className="lic-quiet">{R.heading}</p>
      <div className="lic-actions">
        {reportItems(host.eula).map((item) =>
          item === "mail-issue" ? (
            <button key={item} className="lic-btn" onClick={() => reportIssue(host)}>
              {R.reportIssue}
            </button>
          ) : item === "mail-feature" ? (
            <button key={item} className="lic-btn" onClick={() => requestFeature(host)}>
              {R.requestFeature}
            </button>
          ) : (
            <button key={item} className="lic-btn" aria-describedby={noteId} onClick={() => openIssueOnGitHub(host)}>
              {R.openIssueOnGitHub}
            </button>
          ),
        )}
      </div>
      <p id={noteId} className="lic-quiet">
        {R.githubIsPublic}
      </p>
    </div>
  );
}

/* ── About ────────────────────────────────────────────────────────────────── */

/**
 * ⚠ `onShow` moves the dialog to another of its views. Only an OPEN product's About links
 * anywhere: decided 2026-10-10, About names the licence and leads to its text and
 * to the Acknowledgements, so a reader who wants either is one press away rather than three menus.
 */
function About({ host, titleId, onShow }: { host: LicenseHost; titleId: string; onShow: (v: HelpDialogKind) => void }) {
  const open = isOpenLicence(host.eula) ? host.eula : null;
  const [accepted, setAccepted] = useState<string>("");
  useEffect(() => {
    // ⚠ An open product reads NOTHING from disk: a `license.json` left by a beta is ignored.
    if (open) return;
    void host.load().then((raw) => setAccepted(acceptanceSummary(parseState(raw).acceptance, textOf(host))));
  }, [host, open]);

  const T = textOf(host);
  const O = openTextOf(host);
  /*
   * ⚠⚠ The facts, and WHICH facts, come from `aboutRows` (core/gate.ts) — pure, and held under
   * plain node by amalgative-support's `licence/src/core/open.test.ts`: an open product shows
   * License and NEVER Expires or Agreement. The release date when there is one AND the build date
   * come from `buildDateRows` inside it — held by `licence/src/core/gate.test.ts` — so the About
   * box and the licence panel cannot differ. ⚠ Named WITH the repository: the tests are not
   * vendored, so in an application's copy a bare test name names nothing.
   */
  const row = (r: AboutRow) => {
    switch (r.kind) {
      case "build":
        return [T.buildLabel, <code>{host.build.canonical}</code>] as const;
      case "released":
      case "built":
        return [r.kind === "built" ? T.builtLabel : T.releasedLabel, r.date] as const;
      case "platform":
        return [T.platformLabel, host.build.platform] as const;
      case "expires":
        return [T.expiresLabel, r.days > 0 ? T.expiresInLabel(r.days) : T.buildHasExpired] as const;
      case "agreement":
        return [T.agreementLabel, accepted] as const;
      case "licence":
        return [O.licenceLabel, r.name] as const;
    }
  };
  return (
    <div className="lic-body lic-narrow">
      <h1 id={titleId}>{host.build.product}</h1>
      <p className="lic-version">{host.build.display}</p>
      <dl className="lic-facts">
        {aboutRows(host.eula, host.build, Date.now()).map((r) => {
          const [label, value] = row(r);
          return (
            <Fragment key={r.kind}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          );
        })}
      </dl>
      {open && (
        <>
          <p>{open.copyright}</p>
          <p>{O.withoutWarranty(host.build.product)}</p>
          <div className="lic-actions">
            <button className="lic-btn" onClick={() => onShow("eula")}>
              {O.readTheLicence}
            </button>
            <button className="lic-btn" onClick={() => onShow("acknowledgements")}>
              {T.acknowledgements}
            </button>
          </div>
        </>
      )}
      {host.eula.publicRepo && <ReportSection host={host} />}
      {/*
        ⚠ The full identity string, selectable, because this is what a bug report
        needs and no licence key exists to identify a build.
      */}
      <p className="lic-quiet">{T.copyThisLine}</p>
      <pre className="lic-ident">{host.build.full}</pre>
      {/* ⚠ "All rights reserved" is the beta's line. An open product's copyright line is above,
          from the compiled-in licence, and reserving every right would contradict it. */}
      {!open && <p className="lic-quiet">© 2026 Amalgative LLC. All rights reserved.</p>}
    </div>
  );
}

/* ── Acknowledgements ─────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **A LICENCE OBLIGATION, not a courtesy.** MIT, BSD and Apache-2.0 all
 * require the copyright and permission text to be reproduced in a binary
 * distribution. Every dependency that ships one is listed with its full text.
 *
 * ⚠ Loaded LAZILY. The notices are ~590 KB even after deduplication (3.2 MB
 * before — 456 licence files are only 134 distinct documents), so they get their
 * own Vite chunk and cost nothing until somebody opens this screen.
 */
function Acknowledgements({ host, titleId }: { host: LicenseHost; titleId: string }) {
  const T = textOf(host);
  const [mod, setMod] = useState<NoticesModule | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!host.loadNotices) {
      setFailed(true);
      return;
    }
    let live = true;
    host
      .loadNotices()
      .then((m) => live && setMod(m))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [host]);

  if (failed) {
    return (
      <div className="lic-body lic-narrow">
        <h1 id={titleId}>{T.acknowledgements}</h1>
        <p>
          {T.noticesFailed} <code>https://amalgative.com/legal/acknowledgements/</code>
        </p>
      </div>
    );
  }
  if (!mod) {
    return (
      <div className="lic-body lic-narrow">
        <h1 id={titleId}>{T.acknowledgements}</h1>
        <p className="lic-quiet">{T.loading}</p>
      </div>
    );
  }

  const q = filter.trim().toLowerCase();
  const shown = q ? mod.NOTICES.filter((n) => n.name.toLowerCase().includes(q) || n.license.toLowerCase().includes(q)) : mod.NOTICES;

  return (
    <div className="lic-body">
      <header className="lic-head">
        <h1 id={titleId}>{T.acknowledgements}</h1>
        <p className="lic-quiet">{T.noticesIntro(host.build.product, mod.NOTICES.length)}</p>
      </header>
      <input
        className="lic-filter"
        type="search"
        placeholder={T.filterPlaceholder}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        aria-label={T.filterAria}
      />
      <div className="eula-scroll" tabIndex={0}>
        {shown.length === 0 && <p className="lic-quiet">{T.nothingMatches(filter)}</p>}
        {shown.map((n) => {
          const key = `${n.name}@${n.version}`;
          const isOpen = open === key;
          const text = n.textIndex === null ? null : mod.LICENSE_TEXTS[n.textIndex];
          return (
            <div className="ack-row" key={key}>
              <button
                className="ack-head"
                onClick={() => setOpen(isOpen ? null : key)}
                aria-expanded={isOpen}
                disabled={!text}
              >
                <span className="ack-name">{n.name}</span>
                <span className="ack-ver">{n.version}</span>
                <span className="ack-lic">{n.license}</span>
                <span className="ack-arrow">{text ? (isOpen ? "▾" : "▸") : ""}</span>
              </button>
              {isOpen && text && <pre className="ack-text">{text}</pre>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── the shell ────────────────────────────────────────────────────────────── */

export interface HelpDialogProps {
  readonly kind: HelpDialogKind;
  readonly host: LicenseHost;
  readonly onClose: () => void;
  /**
   * Where keyboard focus goes on close when whatever opened the dialog has gone — a menu row
   * unmounts with its menu. Optional: without it focus returns to the opener if it is still on the
   * page, and otherwise is left where the browser puts it. ⚠ The HOST answers, because only it knows
   * what the sensible home for the keyboard is (Sequence: its grid).
   */
  readonly returnFocus?: () => HTMLElement | null;
}

export function HelpDialog({ kind, host, onClose, returnFocus }: HelpDialogProps) {
  const T = textOf(host);
  /**
   * ⚠⚠ **A modal for the keyboard as well as the eye** (2026-10-07). Esc already closed it; nothing
   * kept Tab inside — it walked out behind the backdrop into the application, which then took arrow
   * keys and Enter — and closing dropped focus on `<body>`. `useFocusTrap` moves focus in on open,
   * wraps Tab and Shift+Tab, and gives focus back on close. The visible heading names the dialog.
   */
  const titleId = useId();
  const frameRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(frameRef, { fallback: returnFocus });
  const O = openTextOf(host);
  const open = isOpenLicence(host.eula) ? host.eula : null;

  /*
   * ⚠ The view on screen. It starts as the `kind` the host asked for and moves only when an open
   * product's About box links elsewhere — a beta dialog never moves. "Back" returns to `kind`.
   * A host that re-targets an open dialog (picks another Help entry while one is up) wins.
   */
  const [view, setView] = useState<HelpDialogKind>(kind);
  useEffect(() => setView(kind), [kind]);
  /*
   * ⚠⚠ The control that moved the view has just UNMOUNTED with the old view, which drops focus
   * on <body> — outside the dialog, where the trap only catches it on the next Tab and a screen
   * reader announces nothing. Focus goes to the new view's first stop instead. Not on the first
   * render: `useFocusTrap` has already put focus in on open.
   */
  const shown = useRef(false);
  useEffect(() => {
    if (!shown.current) {
      shown.current = true;
      return;
    }
    const frame = frameRef.current;
    if (frame) stopsIn(frame)[0]?.focus();
  }, [view]);

  const [accepted, setAccepted] = useState<string>("");
  useEffect(() => {
    // ⚠ An open product has no acceptance to report and reads nothing from disk.
    if (view !== "eula" || open) return;
    void host.load().then((raw) => setAccepted(acceptanceSummary(parseState(raw).acceptance, T)));
  }, [view, host, T, open]);

  /*
   * ⚠⚠ ONE listener for the dialog's life, reading onClose through a ref. It was
   * re-subscribed on every new `onClose` — and hosts pass an inline arrow. Measured in
   * Redline 2026-09-14: a real Escape reached an EARLIER window listener (the canvas's
   * own Escape → back to Select), whose store update re-rendered the host synchronously
   * mid-dispatch; that removed this listener before its turn and added a new one the
   * dispatch never sees — so Escape did nothing, while a synthetic event (which the
   * canvas ignores) closed it. Nothing was stopping the event.
   *
   * ⚠⚠ And only while this dialog is the modal ON TOP (2026-10-10): an Escape meant for the host's
   * save chooser — opened above this by "Save a copy" — closed this dialog as well. `escapeClosesTop`
   * asks the same `isTopModal` rule that decides who keeps Tab, and when another modal is above it
   * leaves the key alone entirely (no stopPropagation, no preventDefault).
   */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = escapeClosesTop(() => frameRef.current, () => onCloseRef.current());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      ref={frameRef}
      className="lic-overlay lic-help"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="lic-card">
        {view === "about" && <About host={host} titleId={titleId} onShow={setView} />}
        {view === "acknowledgements" && <Acknowledgements host={host} titleId={titleId} />}
        {/*
          ⚠⚠ An OPEN product's document is its LICENCE (`spec.md` §6.7): the same data path as the
          agreement — `host.eula` — with a different title, shown as the plain text it is, and NO
          acceptance footer, because nothing was accepted and nothing is stored.
        */}
        {view === "eula" && open && (
          <div className="lic-body">
            <header className="lic-head">
              <h1 id={titleId}>{O.licenceTitle}</h1>
              <p className="lic-quiet">
                {O.licenceSubtitle({ product: host.build.product, display: host.build.display, name: licenceNameLine(open) })}
              </p>
              <p className="lic-quiet">{open.copyright}</p>
            </header>
            <EulaView text={T} markdown={open.markdown} plain={{ label: open.name }} />
          </div>
        )}
        {view === "eula" && !open && (
          <div className="lic-body">
            <header className="lic-head">
              <h1 id={titleId}>{T.eulaTitle}</h1>
              <p className="lic-quiet">
                {/*
                  ⚠ The product AND this build's version: "(released …)" beside the
                  product name alone would read as the product's first release.
                */}
                {T.agreementSubtitle({
                  display: `${host.eula.product} ${host.build.display}`,
                  effectiveDate: host.eula.effectiveDate,
                  releasedOn: releaseDateOf(host.build),
                })}
              </p>
            </header>
            {/*
              ⚠ The acceptance footer is the POINT of this menu entry. The question
              somebody opens it to answer is usually "what did I agree to, and when".
            */}
            <EulaView text={T} markdown={host.eula.markdown} footer={<p className="lic-accepted">{accepted}</p>} />
          </div>
        )}
        <div className="lic-actions lic-dialog-foot">
          {/*
            ⚠ A beta dialog offers the agreement on every view, as it always has. An open product
            offers the licence where the licence IS — About links to it, and a "Save a copy" under
            the notices would read as saving the notices.
          */}
          {(!open || view === "eula") && (
            <button
              className="lic-btn lic-plain"
              onClick={() => void host.saveTextAs(documentFileName(host.eula), host.eula.markdown).catch(hostActionFailed("Save a copy"))}
            >
              {T.saveACopy}
            </button>
          )}
          <span className="lic-spacer" />
          {view !== kind && (
            <button className="lic-btn" onClick={() => setView(kind)}>
              {O.back}
            </button>
          )}
          <button className="lic-btn" onClick={onClose}>
            {T.close}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── the actions an app's Help menu wires up ──────────────────────────────── */

/*
 * ⚠ Each ends in `.catch(hostActionFailed(…))` — a failed browser or mail-client launch is logged by
 * name rather than left as an unhandled rejection (`core/host.ts`; amalgative-support's
 * `licence/src/ui/hostActions.test.ts`). The mail ones name the address, so whoever reads the log
 * knows where the person was trying to write.
 */
export function reportIssue(host: LicenseHost): void {
  const subject = issueMailSubject(host.build, "Issue");
  const body = issueMailBody(host.build, "Issue", host.eula);
  void host.openMail(SUPPORT_EMAIL, subject, body).catch(hostActionFailed(`Report an Issue (mail to ${SUPPORT_EMAIL})`));
}

export function requestFeature(host: LicenseHost): void {
  const subject = issueMailSubject(host.build, "Feature request");
  const body = issueMailBody(host.build, "Feature request", host.eula);
  void host.openMail(SUPPORT_EMAIL, subject, body).catch(hostActionFailed(`Request a Feature (mail to ${SUPPORT_EMAIL})`));
}

/**
 * Help ▸ Open an Issue on GitHub… — a pre-filled NEW issue in the product's public repository, in
 * the system browser. Does nothing for a product with no public repository (`reportItems` does not
 * offer it there). ⚠ The public warning goes beside wherever this is offered: `ReportText.githubIsPublic`.
 */
export function openIssueOnGitHub(host: LicenseHost): void {
  const url = githubIssueUrl(host.build, host.eula);
  if (url) void host.openExternal(url).catch(hostActionFailed("Open an Issue on GitHub"));
}

export function supportDevelopment(host: LicenseHost): void {
  void host.openExternal(KOFI_URL).catch(hostActionFailed("Support development"));
}

export function openDocumentation(host: LicenseHost): void {
  void host.openExternal(host.docsUrl).catch(hostActionFailed("Documentation"));
}
