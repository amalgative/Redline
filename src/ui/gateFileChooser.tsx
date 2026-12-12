import { createRoot } from "react-dom/client";
import { FileChooser } from "./common/FileChooser";
import { fileDialogAvailable } from "./common/fileDialogRequest";
import { chooserFs } from "../ipc/chooserFs";

/**
 * A file chooser for a question asked BEFORE the application exists.
 *
 * ⛔ The first-run licence agreement has a "Save a copy…" button, and the screen it is on is
 * drawn instead of the application (`LicenseGate` renders the gate OR its children). The
 * chooser is mounted by `App`, so on that screen nothing answered a request for a path and
 * the button did nothing — no window, no error (found 2026-10-07). The owner chose to show the chooser there too.
 *
 * ⚠ **Mounted when asked, not at startup.** It is its own small React root on `<body>`, made
 * when the question is asked and removed when it is answered, so the startup path — the one
 * every launch takes — is untouched, and there are never two choosers waiting on one
 * listener. When the application's chooser IS on screen, this does nothing but ask.
 *
 * ⚠ The plain chooser: no favourites, no recent files, no previews. Those belong to the
 * application's settings and stores, which have not been read yet on this screen, and a
 * person saving a licence text needs a folder and a name.
 *
 * ⚠ `filedlg-over-gate` is what puts it above the gate — `tokens.css`, beside
 * `.modal-backdrop`, says why its layer EQUALS the gate's and why that is enough.
 */
const NO_PREFS = { favourites: [] as string[], onFavouritesChange: () => {}, recent: [] as string[] };

/** How long to wait for a mounted chooser to start listening before asking anyway. */
const MOUNT_WAIT_MS = 2000;

export async function withFileChooser<T>(ask: () => Promise<T>): Promise<T> {
  if (fileDialogAvailable()) return ask();
  const el = document.createElement("div");
  el.className = "filedlg-over-gate";
  document.body.appendChild(el);
  const root = createRoot(el);
  try {
    root.render(<FileChooser fs={chooserFs} prefs={NO_PREFS} neutralButtonClass="tool" affirmingButtonClass="btn" dangerButtonClass="btn btn-danger" />);
    // The chooser starts listening in an effect, a beat after it is rendered. Asking before
    // then would be answered "cancelled" by nobody.
    const until = Date.now() + MOUNT_WAIT_MS;
    while (!fileDialogAvailable() && Date.now() < until) await new Promise((r) => setTimeout(r, 16));
    return await ask();
  } finally {
    root.unmount();
    el.remove();
  }
}
