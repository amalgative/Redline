// ⚠ VENDORED from amalgative-support/licence/src/ui/LicensePanel.tsx - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
import { Fragment, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { LicenseHost } from "../core/host.ts";
import { hostActionFailed } from "../core/host.ts";
import { acceptanceSummary } from "../core/acceptance.ts";
import { parseState } from "../core/state.ts";
import { buildDateRows, daysUntilExpiry, documentFileName, licenceNameLine } from "../core/gate.ts";
import { openTextOf, textOf } from "../core/text.ts";
import { isOpenLicence, type AcceptanceRecord, type OpenLicence } from "../core/types.ts";
import { HelpDialog, supportDevelopment } from "./HelpDialogs.tsx";

/**
 * Settings ▸ Licence — the beta agreement's panel, or an open product's (`spec.md` §6.7).
 *
 * ⚠ Chosen by the compiled-in document, like everything else about the mode: a host passes
 * nothing new.
 */
export function LicensePanel({ host }: { host: LicenseHost }) {
  return isOpenLicence(host.eula) ? <OpenLicencePanel host={host} licence={host.eula} /> : <AgreementPanel host={host} />;
}

/**
 * Settings ▸ Licence for an OPEN product: the build, the licence, and nothing to accept or expire.
 *
 * ⚠⚠ Decided 2026-10-10: no agreement, no expiry, anywhere. So this panel reads NOTHING from disk —
 * there is no acceptance to show, and a `license.json` left by an earlier beta is ignored, not
 * migrated — and it says nothing about "where this is stored", because nothing is.
 *
 * ⚠ "Read the license…" opens the same Help dialog Help ▸ License does, PORTALLED to `<body>`:
 * this panel sits inside the host's settings frame, and a fixed overlay drawn in place would be
 * confined by whatever stacking context that frame makes (Sequence measured exactly that for its
 * menu bar, 2026-10-07). The dialog traps focus and gives it back to this button on close.
 */
function OpenLicencePanel({ host, licence }: { host: LicenseHost; licence: OpenLicence }) {
  const T = textOf(host);
  const O = openTextOf(host);
  const [reading, setReading] = useState(false);
  const save = useCallback(
    () => void host.saveTextAs(documentFileName(licence), licence.markdown).catch(hostActionFailed("Save a copy of the license")),
    [host, licence],
  );

  return (
    <div className="licpanel">
      <section>
        <h3>{T.thisBuild}</h3>
        <dl className="lic-facts">
          <dt>{T.versionLabel}</dt>
          <dd>{host.build.display}</dd>
          {buildDateRows(host.build).map((r) => (
            <Fragment key={r.kind}>
              <dt>{r.kind === "built" ? T.builtLabel : T.releasedLabel}</dt>
              <dd>{r.date}</dd>
            </Fragment>
          ))}
        </dl>
      </section>

      <section>
        <h3>{T.licenseHeading}</h3>
        <dl className="lic-facts">
          <dt>{O.licenceLabel}</dt>
          <dd>{licenceNameLine(licence)}</dd>
        </dl>
        {/* ⚠ A line of its own, as in About: under a "Copyright" label it read "Copyright Copyright ©…". */}
        <p>{licence.copyright}</p>
        <p>{O.withoutWarranty(host.build.product)}</p>
        <div className="lic-actions">
          <button className="lic-btn" onClick={() => setReading(true)}>
            {O.readTheLicenceEllipsis}
          </button>
          <button className="lic-btn" onClick={save}>
            {O.saveLicenceCopy}
          </button>
        </div>
      </section>

      <section>
        <h3>{O.supportHeading}</h3>
        <p className="lic-quiet">{T.contributionsNote}</p>
        <div className="lic-actions">
          <button className="lic-btn" onClick={() => supportDevelopment(host)}>
            {T.supportDevelopment}
          </button>
        </div>
      </section>

      {reading && createPortal(<HelpDialog kind="eula" host={host} onClose={() => setReading(false)} />, document.body)}
    </div>
  );
}

/**
 * Settings ▸ Licence for a BETA agreement.
 *
 * ⚠ **In beta this section is about CONSENT AND IDENTITY, not entitlement.** No
 * licence keys are issued, so there is no key field, no tier read-out and — the
 * one that matters — **no Buy button**. A Buy button for a capability that does
 * not exist yet is the "coming soon" problem in its most expensive form
 * (`feature-gating.md` §6).
 *
 * What it does carry is genuinely useful: which agreement was accepted and when,
 * how long this build has left, and where the file lives so a support
 * conversation can say "open this" rather than "it depends on your operating
 * system".
 *
 * ⚠ The key field, tier, expiry and Buy arrive at GA (`spec.md` §0.1 G3). The
 * section exists now so that adding them is a change to one component rather
 * than a new place in three settings surfaces.
 */
function AgreementPanel({ host }: { host: LicenseHost }) {
  const [acceptance, setAcceptance] = useState<AcceptanceRecord | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [path, setPath] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void host.load().then((raw) => {
      if (!live) return;
      setAcceptance(parseState(raw).acceptance);
      setLoaded(true);
    });
    void host.configPath?.().then((p) => live && setPath(p));
    return () => {
      live = false;
    };
  }, [host]);

  const T = textOf(host);
  const days = daysUntilExpiry(host.build, Date.now());
  const save = useCallback(
    () => void host.saveTextAs(`${host.eula.id}.md`, host.eula.markdown).catch(hostActionFailed("Save a copy of the agreement")),
    [host],
  );

  return (
    <div className="licpanel">
      <section>
        <h3>{T.thisBuild}</h3>
        <dl className="lic-facts">
          <dt>{T.versionLabel}</dt>
          <dd>{host.build.display}</dd>
          {/* ⚠ See HelpDialogs: `buildDateRows` decides both panels' dates. */}
          {buildDateRows(host.build).map((r) => (
            <Fragment key={r.kind}>
              <dt>{r.kind === "built" ? T.builtLabel : T.releasedLabel}</dt>
              <dd>{r.date}</dd>
            </Fragment>
          ))}
          {days !== null && (
            <>
              <dt>{T.expiresLabel}</dt>
              <dd>
                {days > 0 ? (
                  <>
                    {T.expiresInLabel(days)}
                    {days <= 30 && <span className="licpanel-warn">{T.updateSoon}</span>}
                  </>
                ) : (
                  T.buildHasExpired
                )}
              </dd>
            </>
          )}
        </dl>
        {/*
          ⚠ Beta builds expire and release builds do not, so the explanation is
          only shown where it applies — a permanent note about expiry on a build
          that never expires is noise that trains people to skip this panel.
        */}
        {days !== null && (
          <p className="lic-quiet">{T.betaExpiryNote}</p>
        )}
      </section>

      <section>
        <h3>{T.agreementHeading}</h3>
        {!loaded ? (
          <p className="lic-quiet">{T.reading}</p>
        ) : (
          <dl className="lic-facts">
            <dt>{T.statusLabel}</dt>
            <dd>{acceptanceSummary(acceptance, T)}</dd>
            {acceptance?.acceptedByName && (
              <>
                <dt>{T.nameLabel}</dt>
                <dd>{acceptance.acceptedByName}</dd>
              </>
            )}
            {acceptance?.acceptedByEmail && (
              <>
                <dt>{T.emailLabel}</dt>
                <dd>{acceptance.acceptedByEmail}</dd>
              </>
            )}
            <dt>{T.agreementLabel}</dt>
            <dd>
              <code>{host.eula.id}</code>
            </dd>
          </dl>
        )}
        {/*
          ⚠ Says where the name and email went, in the panel that shows them.
          The agreement says it too (§8), but somebody looking at their own name
          on screen is entitled to be told there and then.
        */}
        {(acceptance?.acceptedByName || acceptance?.acceptedByEmail) && (
          <p className="lic-quiet">{T.neverSentNote}</p>
        )}
        <div className="lic-actions">
          <button className="lic-btn" onClick={save}>
            {T.saveAgreementCopyEllipsis}
          </button>
        </div>
      </section>

      <section>
        <h3>{T.licenseHeading}</h3>
        {/*
          ⚠ States plainly that the beta is free and unlicensed rather than
          leaving an empty section that reads as unfinished. The honest sentence
          is shorter than the UI that would replace it.
        */}
        <p>{T.freeOfCharge(host.build.product)}</p>
        <p className="lic-quiet">{T.contributionsNote}</p>
        <div className="lic-actions">
          <button className="lic-btn" onClick={() => supportDevelopment(host)}>
            {T.supportDevelopment}
          </button>
        </div>
      </section>

      {path && (
        <section>
          <h3>{T.whereThisIsStored}</h3>
          <pre className="lic-ident">{path}</pre>
        </section>
      )}
    </div>
  );
}
