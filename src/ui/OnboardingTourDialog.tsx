import { useEffect, useState } from "react";
import { useT } from "./useT";
import { ONBOARDING_TRACKS, getOnboardingTrack } from "../engine/settings/onboardingTour";
import { bus } from "../ipc/bus";
import { useProfilesStore } from "../state/profilesStore";
import { useSettingsStore } from "../state/settingsStore";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function OnboardingTourDialog({ open, onClose }: Props) {
  const tr = useT();
  const savedRole = useSettingsStore((s) => s.settings.behavior.onboardingRole);
  const [selectedTrackId, setSelectedTrackId] = useState<string>(() => getOnboardingTrack(savedRole).id);
  const [stepIndex, setStepIndex] = useState(0); // 0 = role picker, 1..N = track steps
  const [applyLayout, setApplyLayout] = useState(false);

  useModalEscape(open, onClose);

  useEffect(() => {
    if (!open) return;
    setSelectedTrackId(getOnboardingTrack(savedRole).id);
    setStepIndex(0);
  }, [open, savedRole]);

  if (!open) return null;

  const track = getOnboardingTrack(selectedTrackId);
  const totalSteps = track.steps.length;
  const activeStep = stepIndex > 0 ? track.steps[stepIndex - 1] : null;

  const finish = () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: {
        ...s.behavior,
        onboardingCompleted: true,
        onboardingRole: track.id,
      },
    }));
    onClose();
  };

  const handleNext = () => {
    if (stepIndex === 0 && applyLayout) {
      useProfilesStore.getState().applyView(track.rolePresetId);
    }
    if (stepIndex < totalSteps) {
      setStepIndex(stepIndex + 1);
    } else {
      finish();
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--wide"
        data-testid="onboarding-tour-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.tour.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{activeStep ? `${track.title} — Step ${stepIndex} of ${totalSteps}` : tr("dlg.tour.title")}</strong>
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal-body dlg-body dlg-form">
          {stepIndex === 0 ? (
            <>
              <p className="hint">
                Choose a workflow track to walk through Redline&rsquo;s key panels and tools. You can reopen this tour anytime from <strong>Help ▸ Interactive Role Tour…</strong>.
              </p>
              <div className="tour-grid">
                {ONBOARDING_TRACKS.map((t) => {
                  const selected = t.id === selectedTrackId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`tour-card${selected ? " tour-card--active" : ""}`}
                      aria-pressed={selected}
                      data-testid={`tour-track-${t.id}`}
                      onClick={() => setSelectedTrackId(t.id)}
                    >
                      <strong>{t.title}</strong>
                      <span className="hint">{t.subtitle}</span>
                    </button>
                  );
                })}
              </div>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  checked={applyLayout}
                  onChange={(e) => setApplyLayout(e.target.checked)}
                />
                <span>Apply matching role workspace layout (keeps all open documents &amp; markups intact)</span>
              </label>
            </>
          ) : (
            activeStep && (
              <div className="dlg-card" data-testid="tour-step-card">
                <h4 className="tour-step-title">{activeStep.title}</h4>
                <p>{activeStep.body}</p>
                <div className="vp-preview">
                  <span className="hint">
                    <strong>Tip:</strong> {activeStep.tip}
                  </span>
                </div>
                {activeStep.panelId && (
                  <div className="pnl-btnrow">
                    <button
                      type="button"
                      className="tool"
                      data-testid="tour-open-panel"
                      onClick={() => bus.emit("panel:open", { id: activeStep.panelId as never })}
                    >
                      Open {activeStep.panelId} panel
                    </button>
                  </div>
                )}
              </div>
            )
          )}
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta" role="status" aria-live="polite">
            {stepIndex === 0 ? `${ONBOARDING_TRACKS.length} role tracks` : `Step ${stepIndex} of ${totalSteps}`}
          </span>
          <span className="spacer" />
          {stepIndex > 0 && (
            <button type="button" className="tool" onClick={() => setStepIndex(stepIndex - 1)}>
              Back
            </button>
          )}
          <button type="button" className="tool" onClick={onClose}>
            Skip
          </button>
          <button
            type="button"
            className="btn"
            data-testid={stepIndex >= totalSteps ? "tour-finish-btn" : "tour-next-btn"}
            onClick={handleNext}
          >
            {stepIndex === 0 ? "Start Track" : stepIndex >= totalSteps ? "Finish Tour" : "Next"}
          </button>
        </footer>
      </div>
    </div>
  );
}
