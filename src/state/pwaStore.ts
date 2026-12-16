import { create } from "zustand";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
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

export const usePwaStore = create<PwaState>(() => ({
  canInstall: false,
  installed: false,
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
  waitingWorker = null;
  usePwaStore.setState({ canInstall: false, installed: false, isOffline: false, updateAvailable: false });
}

export function initPwaListeners(): void {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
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
