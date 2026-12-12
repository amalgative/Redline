// ⚠ VENDORED from amalgative-support/updater/src/ui/UpdateStatusView.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node updater/tools/sync.mjs "<this app>"
// Drift is caught by: node updater/tools/sync.mjs "<this app>" --check
import type { ReactNode } from "react";
import { DD, DT, FACTS } from "./facts";
import { selfUpdates, type InstallSource } from "../core/host";
import type { UpdateStage } from "../core/policy";

/**
 * `updates.md` §5's update panel, the half that is not about DOCUMENTS.
 *
 * ## ⚠⚠⚠ WHY THE CUT IS HERE AND NOWHERE ELSE
 *
 * The panel had two mutually exclusive modes and always did — `unsaved ? … : …`
 * in the body AND in the footer. One of them lists the drawings that will be
 * saved before restarting; the other shows a version, a size, release notes and
 * three buttons. **The first is Draft's noun and the second is nobody's.**
 *
 * So this module takes the second and leaves the first entirely with the
 * application: `UpdateStatusBody` and `UpdateStatusFooter` are the `else`
 * branches, exported separately so the app keeps its own modal shell and its own
 * branching. An app with no unsaved-work concept renders these two and is done;
 * Draft wraps them in the prompt it already had.
 *
 * ⚠ **The shell is deliberately NOT here.** Owning the modal would mean owning
 * the branch, and the branch is the thing that differs per app. A module that
 * took `unsavedPrompt` as a slot would be asking every app to have that concept.
 *
 * ## ⚠⚠ EVERY WORD ARRIVES AS `text`, and there is no English in this file
 *
 * `ui/common`'s rule, not `licence`'s: no defaults, so a half-wired surface
 * cannot go quiet. `DEFAULT_UPDATER_TEXT`'s sibling for these fields is in
 * `defaultText.ts`, which apps WITHOUT i18n receive and apps with a catalogue
 * do not.
 *
 * ⚠ `bytes` is a FUNCTION supplied by the app because it is PLURALISED — a word
 * — while `MB` and `KB` are unit symbols, canonical in every language. That
 * split is `numbersAndDates.test.ts`'s argument and the conversion stays here.
 */
export interface UpdatePanelText {
  readonly ariaDialog: string;
  readonly titleReady: string;
  readonly titleDownloading: string;
  readonly titleError: string;
  readonly titleAvailable: (version: string) => string;
  readonly titleUpdates: string;

  readonly fieldInstalled: string;
  readonly fieldAvailable: string;
  readonly fieldSize: string;
  readonly fieldReleaseNotes: string;

  /** ⚠ Pluralised by the app — a WORD, unlike MB and KB. */
  readonly bytes: (n: number) => string;
  readonly packageManaged: string;
  readonly progressOf: (done: string, total: string) => string;
  readonly progressSoFar: (done: string) => string;
  readonly keepWorking: string;

  readonly willCloseAndReopen: string;
  readonly nothingInstalls: string;
  readonly later: string;
  readonly installAndRestart: string;
  readonly downloadingButton: string;
  readonly restartNow: string;
}

/** Bytes as something a person reads. Only ever called with a real number. */
function formatBytes(n: number, text: UpdatePanelText): string {
  if (n < 1024) return text.bytes(n);
  const mb = n / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

/** Everything both halves need, so the app assembles it once. */
export interface UpdateStatusProps {
  readonly text: UpdatePanelText;
  readonly stage: UpdateStage;
  readonly source: InstallSource;
  /** The version running now, as the app displays it. */
  readonly installedVersion: string;
  readonly offeredVersion: string | null;
  readonly notes: string | null;
  readonly bytesTotal: number | null;
  readonly bytesDone: number;
  readonly error: string | null;
  /** ⚠ The ONE place the product's URLs live — supplied, never guessed. */
  readonly downloadUrl: string;
  /**
   * ⚠⚠⚠ **THE AFFIRMING BUTTON'S CLASS, SUPPLIED BY THE HOST — see the long
   * note in `facts.ts`.**
   *
   * `btn` means the OPPOSITE thing in two of the three applications: Draft's is
   * neutral and its accent is `btn btn-primary`; Redline's `btn` IS the accent
   * fill and it deleted `btn-primary` deliberately. A module that hardcoded
   * either would render an unstyled button in one repo or re-introduce a class
   * another had removed on purpose.
   *
   * ⚠ So it arrives like `text` does, and for the same reason: an app with its
   * own button language supplies it. Draft `"btn btn-primary"`, Redline `"btn"`.
   */
  readonly affirmingButtonClass: string;
  /**
   * ⚠⚠⚠ **THE DISMISSIVE BUTTON'S CLASS — and leaving it out was a worse bug
   * than the affirming one it was added beside.**
   *
   * The first fix made only the AFFIRMING class host-supplied and left `Later`
   * and the disabled downloading button as a literal `btn`. That is correct in
   * Draft, where `.btn` is neutral. In Redline and Sequence `.btn` IS the accent
   * fill — so **the dismissing action rendered exactly as emphatic as the
   * affirming one.** Sequence's session found it by defining `btn-primary` and
   * discovering both footer buttons still looked identical.
   *
   * ⚠ Unstyled would have been better: it is visibly wrong. This was *styled and
   * flat* — a footer that reads as two equal choices when one of them installs
   * software and restarts the application.
   *
   * ⚠⚠ **A contract naming which classes must EXIST cannot see this.** Sequence
   * satisfied `REQUIRED_HOST_CLASSES` in full and still rendered both buttons
   * the same. What matters is the RELATIONSHIP: these two must be visually
   * distinguishable, the neutral one receding. Hosts map it their own way —
   * Draft `btn` / `btn btn-primary`, Redline and Sequence `tool` / `btn`.
   */
  readonly neutralButtonClass: string;
}

/** §5's title, which the app puts in its own modal header. */
export function updatePanelTitle(p: {
  stage: UpdateStage;
  offeredVersion: string | null;
  text: UpdatePanelText;
}): string {
  const { stage, offeredVersion, text } = p;
  if (stage === "ready") return text.titleReady;
  if (stage === "downloading") return text.titleDownloading;
  if (stage === "error") return text.titleError;
  return offeredVersion ? text.titleAvailable(offeredVersion) : text.titleUpdates;
}

export function UpdateStatusBody(props: UpdateStatusProps): ReactNode {
  const { text, stage, source, installedVersion, offeredVersion, notes, bytesTotal, bytesDone, error, downloadUrl } =
    props;
  return (
    <section>
      <dl style={FACTS}>
        <dt style={DT}>{text.fieldInstalled}</dt>
        <dd style={DD}>{installedVersion}</dd>
        {offeredVersion && (
          <>
            <dt style={DT}>{text.fieldAvailable}</dt>
            <dd style={DD}>{offeredVersion}</dd>
          </>
        )}
        {/*
          §5 asks for the SIZE, shown when it is known and omitted when it is
          not. A static manifest carries no length, so it appears once the
          download's own response reports it. A "Size: unknown" row would be a
          field that says nothing.
        */}
        {bytesTotal !== null && bytesTotal > 0 && (
          <>
            <dt style={DT}>{text.fieldSize}</dt>
            <dd style={DD}>{formatBytes(bytesTotal, text)}</dd>
          </>
        )}
      </dl>

      {/*
        ⚠ U3 requires this to be SAID, with a link — a panel that simply lacked
        a button would read as a broken updater rather than as a packaged
        install.
      */}
      {source === "package" && (
        <p className="hint" style={{ whiteSpace: "normal" }}>
          {text.packageManaged}{" "}
          <a href={downloadUrl} target="_blank" rel="noreferrer">
            {downloadUrl}
          </a>
        </p>
      )}

      {stage === "error" && <p style={{ color: "var(--danger)" }}>{error}</p>}

      {stage === "downloading" && (
        <p>
          {bytesTotal && bytesTotal > 0
            ? text.progressOf(formatBytes(bytesDone, text), formatBytes(bytesTotal, text))
            : text.progressSoFar(formatBytes(bytesDone, text))}
          {" — "}
          <span className="hint">{text.keepWorking}</span>
        </p>
      )}

      {notes && (
        <>
          {/*
            ⚠ A top margin, because `.modal-body h4` sets `0 0 8px` and the
            heading sat flush against the facts list above it. Seen in the
            panel, not in the markup.
          */}
          <h4 style={{ marginTop: 14 }}>{text.fieldReleaseNotes}</h4>
          {/*
            ⚠ TEXT, not markup. The notes come from the update feed, which is a
            file on a CDN — rendering it as HTML would make a compromised or
            mistyped manifest able to put markup inside the application.
          */}
          <p style={{ whiteSpace: "pre-wrap" }}>{notes}</p>
        </>
      )}
    </section>
  );
}

/**
 * §5's footer for the status view.
 *
 * ⚠⚠⚠ **EVERY INSTALLING AFFORDANCE IS GATED ON `canSelfUpdate`.**
 * `updates.md` U3: *"a test must assert that a non-updating install source never
 * renders the 'Install and restart' affordance. This is the specific way this
 * decision goes wrong — a button that cannot work."* On a `.deb`/`.rpm` the
 * package manager owns the binary, and replacing it would leave a managed
 * install inconsistent with its own package database.
 *
 * ⚠ `unknown` is gated too. A host that cannot say how it was installed gets no
 * button — the safe direction.
 *
 * ⚠⚠ **That U3 test reads this file's SOURCE**, line by line, looking for a
 * `stage === "…"` block that renders an installing button without
 * `canSelfUpdate &&` on the same line. It lived against `UpdatePanel.tsx` until
 * these buttons moved here on 2026-08-29 and was re-aimed with them. **Keep the
 * guard and the block on one line** — splitting the condition across lines
 * would defeat the scan without changing behaviour.
 */
export function UpdateStatusFooter(
  props: UpdateStatusProps & {
    readonly onLater: () => void;
    readonly onBeginDownload: () => void;
    readonly onRestart: () => void;
  },
): ReactNode {
  const { text, stage, source, affirmingButtonClass, neutralButtonClass, onLater, onBeginDownload, onRestart } =
    props;
  const canSelfUpdate = selfUpdates(source);
  return (
    <>
      <span className="hint" style={{ whiteSpace: "normal" }}>
        {stage === "ready" ? text.willCloseAndReopen : text.nothingInstalls}
      </span>
      <span className="spacer" />
      <button className={neutralButtonClass} onClick={onLater}>
        {text.later}
      </button>
      {canSelfUpdate && stage === "available" && (
        <button className={affirmingButtonClass} onClick={onBeginDownload}>
          {text.installAndRestart}
        </button>
      )}
      {canSelfUpdate && stage === "downloading" && (
        <button className={neutralButtonClass} disabled>
          {text.downloadingButton}
        </button>
      )}
      {canSelfUpdate && stage === "ready" && (
        <button className={affirmingButtonClass} onClick={onRestart}>
          {text.restartNow}
        </button>
      )}
    </>
  );
}
