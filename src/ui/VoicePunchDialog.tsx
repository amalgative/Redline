import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { AddMarkupsCommand } from "../engine/commands/markupCommands";
import { history } from "../engine/commands/history";
import { docRegistry } from "../engine/documents/registry";
import { PUNCH_TRADES, collectPunchItems } from "../engine/flags/punchList";
import {
  buildPunchFlagFromVoiceDraft,
  isSpeechRecognitionSupported,
  parseVoicePunchTranscript,
} from "../engine/flags/voicePunch";
import type { PunchPriority } from "../engine/scene/markup";
import { currentAuthor } from "../state/authorStore";
import { useDocumentsStore } from "../state/documentsStore";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  defaultTrade?: string;
  onCreated: (msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const PRIORITY_OPTIONS: { value: PunchPriority; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "critical", label: "Critical" },
];

const TRADE_OPTIONS = PUNCH_TRADES.map((t) => ({ value: t, label: t }));

export function VoicePunchDialog({ open, defaultTrade = "General", onCreated, onError, onClose }: Props) {
  const tr = useT();
  const [transcript, setTranscript] = useState("");
  const [title, setTitle] = useState("");
  const [trade, setTrade] = useState(defaultTrade);
  const [priority, setPriority] = useState<PunchPriority>("medium");
  const [location, setLocation] = useState("");
  const [assignee, setAssignee] = useState("");
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState("");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const supported = isSpeechRecognitionSupported();

  const stopListening = () => {
    try {
      recognitionRef.current?.stop();
    } catch {
      /* ignore stop errors when already stopped */
    }
    recognitionRef.current = null;
    setListening(false);
  };

  useModalEscape(open, () => {
    stopListening();
    onClose();
  });

  useEffect(() => {
    if (!open) {
      stopListening();
      return;
    }
    setTranscript("");
    setTitle("");
    setTrade(PUNCH_TRADES.includes(defaultTrade) ? defaultTrade : "General");
    setPriority("medium");
    setLocation("");
    setAssignee("");
    setStatus(
      supported
        ? "Click Start Dictation or type your field punch note below."
        : "Browser speech dictation unavailable — type or paste a transcript below to parse automatically.",
    );
  }, [open, defaultTrade, supported]);

  if (!open) return null;

  const applyTranscript = (raw: string) => {
    setTranscript(raw);
    const parsed = parseVoicePunchTranscript(raw, defaultTrade);
    setTitle(parsed.title);
    setTrade(parsed.trade);
    setPriority(parsed.priority);
    setLocation(parsed.location);
    setAssignee(parsed.assignee);
  };

  const toggleDictation = () => {
    if (listening) {
      stopListening();
      setStatus("Dictation stopped. Review fields before dropping the punch pin.");
      return;
    }
    if (!supported) {
      setStatus("SpeechRecognition is not supported in this runtime. Type the punch note instead.");
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = navigator.language || "en-US";
      rec.onresult = (ev) => {
        const parts: string[] = [];
        for (let i = 0; i < ev.results.length; i++) {
          const item = ev.results[i]?.[0]?.transcript;
          if (item) parts.push(item.trim());
        }
        applyTranscript(parts.join(" "));
      };
      rec.onerror = (ev) => {
        setStatus(`Dictation error: ${ev.error || "microphone unavailable"}. You can edit the transcript manually.`);
        setListening(false);
      };
      rec.onend = () => {
        setListening(false);
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
      setStatus("Listening… describe the punch item, room, priority, and trade.");
    } catch (err) {
      setListening(false);
      setStatus(err instanceof Error ? err.message : "Could not start dictation.");
    }
  };

  const handleCreate = () => {
    const doc = useDocumentsStore.getState().getActive();
    if (!doc) {
      onError("Open a document first.");
      return;
    }
    const sc = sceneOf(useSceneStore.getState(), doc.id);
    const existing = collectPunchItems(sc.markups);
    const nextNumber = `P-${String(existing.length + 1).padStart(2, "0")}`;
    const sz = docRegistry.get(doc.id)?.pageSizes.get(doc.currentPage);
    const defaults = useSceneStore.getState().activeFlagDefaults;
    const draft = {
      title: title.trim() || "Field Punch",
      trade,
      priority,
      location: location.trim(),
      assignee: assignee.trim(),
      comments: transcript.trim(),
      rawTranscript: transcript.trim(),
    };
    const flag = buildPunchFlagFromVoiceDraft(draft, {
      page: doc.currentPage,
      x: (sz?.width ?? 612) * 0.5,
      y: (sz?.height ?? 792) * 0.5,
      layerId: sc.activeLayerId,
      author: currentAuthor(),
      nextNumber,
      color: defaults.color,
    });
    stopListening();
    history.execute(new AddMarkupsCommand(doc.id, [flag], "Voice punch pin"));
    useSceneStore.getState().setSelection(doc.id, [flag.id]);
    onCreated(`Added ${nextNumber} (${trade} · ${priority}) on p.${doc.currentPage + 1}.`);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        stopListening();
        onClose();
      }}
    >
      <div
        className="modal modal--wide"
        data-testid="voice-punch-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.voicePunch.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.voicePunch.title")}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="vp-dictation-row">
            <button
              type="button"
              className={`tool${listening ? " sel" : ""}`}
              data-testid="vp-mic-btn"
              aria-pressed={listening}
              onClick={toggleDictation}
            >
              {listening ? "■ Stop Dictation" : "🎙 Start Dictation"}
            </button>
            <span className="hint" role="status" aria-live="polite" data-testid="vp-status">
              {status}
            </span>
          </div>

          <label className="frow">
            <span>Transcript</span>
            <textarea
              className="vp-transcript"
              data-testid="vp-transcript"
              rows={3}
              placeholder="e.g. Critical electrical issue in Room 204 missing GFCI outlet assign to Apex Electric"
              value={transcript}
              onChange={(e) => applyTranscript(e.target.value)}
            />
          </label>

          <label className="frow">
            <span>Title</span>
            <input
              type="text"
              data-testid="vp-title"
              value={title}
              placeholder="Punch summary"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <div className="vp-grid">
            <label className="frow">
              <span>Trade</span>
              <Select<string>
                value={trade}
                ariaLabel="Punch trade"
                onChange={setTrade}
                options={TRADE_OPTIONS}
              />
            </label>
            <label className="frow">
              <span>Priority</span>
              <Select<PunchPriority>
                value={priority}
                ariaLabel="Punch priority"
                onChange={setPriority}
                options={PRIORITY_OPTIONS}
              />
            </label>
            <label className="frow">
              <span>Location</span>
              <input
                type="text"
                data-testid="vp-location"
                value={location}
                placeholder="Room / Grid"
                onChange={(e) => setLocation(e.target.value)}
              />
            </label>
            <label className="frow">
              <span>Assignee</span>
              <input
                type="text"
                data-testid="vp-assignee"
                value={assignee}
                placeholder="Subcontractor"
                onChange={(e) => setAssignee(e.target.value)}
              />
            </label>
          </div>

          <div className="vp-preview">
            <span className="hint" data-testid="vp-parsed-summary">
              Parsed: <strong>{trade}</strong> · <strong>{priority}</strong>
              {location ? ` · ${location}` : ""}
              {assignee ? ` · ${assignee}` : ""}
            </span>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button
            type="button"
            className="tool"
            onClick={() => {
              stopListening();
              onClose();
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-testid="vp-create-btn"
            disabled={!transcript.trim() && !title.trim()}
            onClick={handleCreate}
          >
            Drop Punch Pin
          </button>
        </footer>
      </div>
    </div>
  );
}
