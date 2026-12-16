import { create } from "zustand";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type PwaShortcutAction = "new-pdf" | "combine" | "create-from-files";

interface LaunchQueueHandleLike {
  getFile: () => Promise<File>;
}

interface LaunchQueueLike {
  setConsumer: (consumer: (params: { files?: LaunchQueueHandleLike[] }) => void) => void;
}

interface PwaState {
  canInstall: boolean;
  installed: boolean;
  isOffline: boolean;
  updateAvailable: boolean;
  promptInstall: () => Promise<boolean>;
  applyUpdate: () => void;
}

interface EventTargetLike {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

interface ServiceWorkerLike extends EventTargetLike {
  state: string;
  postMessage(message: unknown): void;
}

interface ServiceWorkerContainerLike extends EventTargetLike {
  controller?: unknown;
}

interface ServiceWorkerRegistrationLike extends EventTargetLike {
  waiting?: ServiceWorkerLike | null;
  installing?: ServiceWorkerLike | null;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersBound = false;
let waitingWorker: ServiceWorkerLike | null = null;
let applyUpdateDeps: {
  container?: EventTargetLike;
  reload: () => void;
} = {
  container: typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : undefined,
  reload: () => window.location.reload(),
};

/** Whether the web app is currently running inside an installed standalone PWA window. */
export function detectStandalone(
  win: Pick<Window, "matchMedia"> | undefined = typeof window !== "undefined" ? window : undefined,
  nav: { standalone?: boolean } | undefined = typeof navigator !== "undefined"
    ? (navigator as { standalone?: boolean })
    : undefined,
): boolean {
  if (!win && !nav) return false;
  try {
    if (win?.matchMedia?.("(display-mode: standalone)").matches) return true;
    if (win?.matchMedia?.("(display-mode: window-controls-overlay)").matches) return true;
  } catch {
    /* ignore matchMedia unavailability */
  }
  return Boolean(nav?.standalone);
}

/**
 * Consume a manifest shortcut `?action=...` parameter on initial boot and strip
 * it from `window.location` so a page reload does not re-open the dialog.
 */
export function consumePwaShortcutAction(search?: string): PwaShortcutAction | null {
  const fromWindow = search === undefined && typeof window !== "undefined";
  const raw = search ?? (typeof window !== "undefined" ? window.location.search : "");
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const action = params.get("action");
  if (action !== "new-pdf" && action !== "combine" && action !== "create-from-files") {
    return null;
  }
  if (fromWindow && typeof window.history?.replaceState === "function") {
    params.delete("action");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", nextUrl);
  }
  return action;
}

/**
 * Register a PWA File Handling API `window.launchQueue` consumer to open PDFs
 * and images launched from the OS file manager into the installed web app.
 */
export function initPwaLaunchQueue(
  onFiles: (files: File[]) => void | Promise<void>,
  win: { launchQueue?: LaunchQueueLike } | undefined = typeof window !== "undefined"
    ? (window as unknown as { launchQueue?: LaunchQueueLike })
    : undefined,
): boolean {
  const lq = win?.launchQueue;
  if (!lq || typeof lq.setConsumer !== "function") return false;
  lq.setConsumer((params) => {
    const handles = Array.isArray(params?.files) ? params.files : [];
    if (!handles.length) return;
    void Promise.all(
      handles.map((h) => (typeof h?.getFile === "function" ? h.getFile() : Promise.resolve(null))),
    )
      .then((resolved) => {
        const files = resolved.filter((f): f is File => Boolean(f));
        if (files.length > 0) return onFiles(files);
      })
      .catch(() => undefined);
  });
  return true;
}

export const usePwaStore = create<PwaState>(() => ({
  canInstall: false,
  installed: detectStandalone(),
  isOffline: typeof navigator !== "undefined" ? !navigator.onLine : false,
  updateAvailable: false,
  async promptInstall() {
    if (!deferredPrompt) return false;
    const p = deferredPrompt;
    deferredPrompt = null;
    usePwaStore.setState({ canInstall: false });
    try {
      await p.prompt();
      const res = await p.userChoice;
      const accepted = res.outcome === "accepted";
      if (accepted) usePwaStore.setState({ installed: true });
      return accepted;
    } catch {
      return false;
    }
  },
  applyUpdate() {
    const w = waitingWorker;
    if (!w) {
      applyUpdateDeps.reload();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      usePwaStore.setState({ updateAvailable: false });
      applyUpdateDeps.container?.removeEventListener("controllerchange", finish);
      applyUpdateDeps.reload();
    };
    applyUpdateDeps.container?.addEventListener("controllerchange", finish);
    try {
      w.postMessage({ type: "SKIP_WAITING" });
    } catch {
      finish();
      return;
    }
    // Fallback in case the browser already swapped controllers or suppresses controllerchange.
    setTimeout(finish, 1500);
  },
}));

/**
 * Watch a registered ServiceWorkerRegistration for a waiting update (installed
 * in the background while an active controller is serving this tab) and surface it.
 */
export function watchServiceWorkerRegistration(
  reg: ServiceWorkerRegistrationLike,
  onUpdateAvailable?: () => void,
  opts?: {
    container?: ServiceWorkerContainerLike;
    reload?: () => void;
  },
): () => void {
  const container =
    opts?.container ??
    (typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : undefined);
  applyUpdateDeps = {
    container,
    reload: opts?.reload ?? (() => window.location.reload()),
  };

  const notify = (w: ServiceWorkerLike | null | undefined) => {
    if (!w) return;
    waitingWorker = w;
    usePwaStore.setState({ updateAvailable: true });
    onUpdateAvailable?.();
  };

  if (reg.waiting) notify(reg.waiting);

  let cleanupInstalling: (() => void) | null = null;
  const attachInstalling = (w: ServiceWorkerLike | null | undefined) => {
    cleanupInstalling?.();
    cleanupInstalling = null;
    if (!w) return;
    const onStateChange = () => {
      if (w.state === "installed" && container?.controller) {
        notify(w);
      }
    };
    w.addEventListener("statechange", onStateChange);
    cleanupInstalling = () => w.removeEventListener("statechange", onStateChange);
  };

  attachInstalling(reg.installing);
  const onUpdateFound = () => attachInstalling(reg.installing);
  reg.addEventListener("updatefound", onUpdateFound);

  return () => {
    reg.removeEventListener("updatefound", onUpdateFound);
    cleanupInstalling?.();
  };
}

export function resetPwaForTest(): void {
  deferredPrompt = null;
  waitingWorker = null;
  usePwaStore.setState({ canInstall: false, installed: false, isOffline: false, updateAvailable: false });
}

export function initPwaListeners(): void {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  if (detectStandalone()) {
    usePwaStore.setState({ installed: true });
  }
  try {
    const mq = window.matchMedia?.("(display-mode: standalone)");
    mq?.addEventListener?.("change", () => {
      usePwaStore.setState({ installed: detectStandalone() });
    });
  } catch {
    /* ignore matchMedia listener unavailability */
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    usePwaStore.setState({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    usePwaStore.setState({ canInstall: false, installed: true });
  });
  window.addEventListener("online", () => usePwaStore.setState({ isOffline: false }));
  window.addEventListener("offline", () => usePwaStore.setState({ isOffline: true }));
}
