import React from "react";
import ReactDOM from "react-dom/client";
import App from "./ui/App";
import { BootErrorBoundary, renderBootError } from "./ui/BootErrorBoundary";
import { hasTauri } from "./ipc/commands";
import { browserSidecar } from "./ipc/browserSidecar";
import { primeInstallSource } from "./updater/redlineUpdaterHost";
import { startWebUpdateWatch, UPDATE_NOTICE } from "./ipc/webUpdate";
import { useAppStore } from "./state/store";
import { consumeAuthCallbackHash } from "./state/serverAuthStore";
import { initPwaListeners, watchServiceWorkerRegistration } from "./state/pwaStore";
import { installNativeContextMenuSuppressor } from "./ui/nativeContextMenu";
import { LicenseGate } from "./licensing/ui/LicenseGate";
import { redlineHost, primeLicenseHost } from "./licensing/redlineHost";
import "dockview-react/dist/styles/dockview.css";
import "./theme/tokens.css";
import "./licensing/ui/licensing.css";

// Flag the web build (no Tauri window chrome) so the menu bar gets breathing room
// + a larger hit area, since it otherwise sits flush under the browser toolbar.
if (!hasTauri()) document.documentElement.dataset.web = "true";

/**
 * ⚠ A browser moves any saved markups and PDF copies out of `localStorage` into
 * IndexedDB at startup — not lazily on the first document. A quota already full of
 * PDFs fails the SETTINGS and SESSION writes too, and those happen before any
 * document opens. Fire-and-forget: it retries next load on failure.
 */
if (!hasTauri()) void browserSidecar();

/**
 * ⚠ A tab left open keeps running the version it loaded. In a built web page this
 * watches for a newer deploy and offers Reload — it never reloads by itself.
 * See `ipc/webUpdate.ts`; a no-op on the dev server and on desktop.
 */
if (!hasTauri()) {
  void consumeAuthCallbackHash();
  startWebUpdateWatch(
    () => useAppStore.getState().notice === UPDATE_NOTICE,
    () => useAppStore.getState().setNotice(UPDATE_NOTICE, "reload"),
  );
  initPwaListeners();
  if (import.meta.env.PROD && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    void navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        watchServiceWorkerRegistration(reg, () => {
          if (useAppStore.getState().notice !== UPDATE_NOTICE) {
            useAppStore.getState().setNotice(UPDATE_NOTICE, "reload");
          }
        });
        const checkSwUpdate = () => {
          if (document.visibilityState === "visible" && navigator.onLine !== false) {
            void reg.update().catch(() => undefined);
          }
        };
        document.addEventListener("visibilitychange", checkSwUpdate);
        window.addEventListener("online", checkSwUpdate);
        return navigator.serviceWorker.ready.then((readyReg) => {
          const entry =
            document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute("src") ?? null;
          if (entry && readyReg.active) {
            readyReg.active.postMessage({ type: "PRECACHE", entry });
          }
        });
      })
      .catch(() => undefined);
  }
}

/**
 * ⚠ Before the first render, and never removed. A right-click on a surface with
 * no menu of its own should show NOTHING rather than the webview's
 * back/forward/stop/reload — see `nativeContextMenu.ts`.
 */
installNativeContextMenuSuppressor();

/**
 * ⚠ The install source is read ONCE, before anything can render the update panel:
 * whether "Install and restart" exists must not depend on whether the panel was
 * opened before the answer arrived. `unknown` (no button) until it does.
 */
void primeInstallSource();

/**
 * ⚠ The licence gate WRAPS App rather than replacing the render: it returns
 * `children` unchanged the moment there is nothing to ask, which is every launch
 * after the first. `primeLicenseHost` is awaited first because it reads the OS
 * user name for the optional name field, and a promise resolving mid-render
 * would fill that field in under the user's cursor.
 */
void primeLicenseHost()
  .then(() => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <BootErrorBoundary>
          <LicenseGate host={redlineHost}>
            <App />
          </LicenseGate>
        </BootErrorBoundary>
      </React.StrictMode>,
    );
  })
  .catch((err: unknown) => {
    console.error("Boot failed:", err);
    renderBootError(document.getElementById("root"), err);
  });
