import { Component, type ErrorInfo, type ReactNode } from "react";
import ReactDOM from "react-dom/client";

const TITLE = "Amalgative Redline could not start";
const BODY =
  "An unexpected error stopped the application from loading. Reloading usually clears a post-update issue.";
const RELOAD_LABEL = "Reload";

/** Format an unknown thrown or rejected boot value into user-safe text. */
function formatBootError(error: unknown): string {
  if (error === null || error === undefined) return "";
  if (error instanceof Error) return error.message || String(error);
  if (typeof error === "string") return error;
  return String(error);
}

/** Minimal dark-safe fallback screen shown when startup or root render fails. */
function BootErrorView({ error }: { error: unknown }) {
  const detail = formatBootError(error);
  return (
    <div
      role="alert"
      style={{
        minHeight: "100vh",
        boxSizing: "border-box",
        padding: "32px 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-app, #0f1013)",
        color: "var(--text, #e6e8ec)",
        fontFamily: "system-ui, -apple-system, sans-serif",
      }}
    >
      <div
        style={{
          maxWidth: 560,
          width: "100%",
          padding: 24,
          background: "var(--bg-panel, #16181d)",
          border: "1px solid var(--border, #2a2e37)",
          borderRadius: 6,
        }}
      >
        <h1 style={{ margin: "0 0 12px", fontSize: 18, fontWeight: 600 }}>
          {TITLE}
        </h1>
        <p style={{ margin: "0 0 16px", fontSize: 13, lineHeight: 1.5, color: "var(--text-dim, #9aa0ab)" }}>
          {BODY}
        </p>
        {detail && (
          <pre
            style={{
              margin: "0 0 16px",
              padding: 12,
              maxHeight: 200,
              overflow: "auto",
              fontSize: 12,
              lineHeight: 1.4,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: "var(--bg-app, #0f1013)",
              border: "1px solid var(--border, #2a2e37)",
              borderRadius: 4,
            }}
          >
            {detail}
          </pre>
        )}
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            padding: "8px 16px",
            fontSize: 13,
            fontWeight: 500,
            cursor: "pointer",
            background: "var(--accent, #ef4a4a)",
            color: "var(--accent-fg, #f5f7fa)",
            border: "none",
            borderRadius: 4,
          }}
        >
          {RELOAD_LABEL}
        </button>
      </div>
    </div>
  );
}

interface State {
  error: unknown;
  hasError: boolean;
}

/** Root React error boundary so render-time failures never leave a blank white page. */
export class BootErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, hasError: false };

  static getDerivedStateFromError(error: unknown): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("Application render failed:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) return <BootErrorView error={this.state.error} />;
    return this.props.children;
  }
}

/** Render the fallback view directly into `rootEl` when pre-render boot initialization rejects. */
export function renderBootError(rootEl: HTMLElement | null, error: unknown): void {
  if (!rootEl) return;
  try {
    ReactDOM.createRoot(rootEl).render(<BootErrorView error={error} />);
  } catch (mountErr) {
    console.error("Failed to mount boot error view:", mountErr);
    rootEl.textContent = `${TITLE}: ${formatBootError(error)}`;
  }
}
