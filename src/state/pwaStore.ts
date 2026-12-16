import { create } from "zustand";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface PwaState {
  canInstall: boolean;
  installed: boolean;
  isOffline: boolean;
  promptInstall: () => Promise<boolean>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersBound = false;

export const usePwaStore = create<PwaState>(() => ({
  canInstall: false,
  installed: false,
  isOffline: typeof navigator !== "undefined" ? !navigator.onLine : false,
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
}));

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
