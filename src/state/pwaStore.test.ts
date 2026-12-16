import { test } from "node:test";
import assert from "node:assert/strict";
import {
  consumePwaShortcutAction,
  detectStandalone,
  initPwaLaunchQueue,
  resetPwaForTest,
  usePwaStore,
  watchServiceWorkerRegistration,
} from "./pwaStore.ts";

class FakeTarget {
  private listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
}

test("watchServiceWorkerRegistration surfaces an already-waiting worker and applies SKIP_WAITING", () => {
  resetPwaForTest();
  const posted: unknown[] = [];
  let reloaded = 0;
  const container = new FakeTarget();
  const waiting = {
    state: "installed",
    postMessage(msg: unknown) {
      posted.push(msg);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const reg = Object.assign(new FakeTarget(), { waiting, installing: null });

  let notified = 0;
  const stop = watchServiceWorkerRegistration(
    reg,
    () => {
      notified++;
    },
    {
      container: Object.assign(container, { controller: {} }),
      reload: () => {
        reloaded++;
      },
    },
  );

  assert.equal(notified, 1);
  assert.equal(usePwaStore.getState().updateAvailable, true);

  usePwaStore.getState().applyUpdate();
  assert.deepEqual(posted, [{ type: "SKIP_WAITING" }]);
  assert.equal(reloaded, 0);

  container.emit("controllerchange");
  assert.equal(reloaded, 1);
  assert.equal(usePwaStore.getState().updateAvailable, false);
  stop();
});

test("watchServiceWorkerRegistration detects updatefound -> installed when a controller is active", () => {
  resetPwaForTest();
  let notified = 0;
  const container = new FakeTarget();
  const installing = Object.assign(new FakeTarget(), {
    state: "installing",
    postMessage: () => {},
  });

  const reg = Object.assign(new FakeTarget(), {
    waiting: null as typeof installing | null,
    installing: null as typeof installing | null,
  });

  const stop = watchServiceWorkerRegistration(
    reg,
    () => {
      notified++;
    },
    {
      container: Object.assign(container, { controller: {} }),
      reload: () => {},
    },
  );

  assert.equal(usePwaStore.getState().updateAvailable, false);
  reg.installing = installing;
  reg.emit("updatefound");
  assert.equal(usePwaStore.getState().updateAvailable, false);

  installing.state = "installed";
  installing.emit("statechange");
  assert.equal(notified, 1);
  assert.equal(usePwaStore.getState().updateAvailable, true);
  stop();
});

test("detectStandalone, consumePwaShortcutAction, and initPwaLaunchQueue handle browser PWA launch signals", async () => {
  assert.equal(
    detectStandalone(
      {
        matchMedia: (q: string) => ({ matches: q.includes("standalone") }) as MediaQueryList,
      },
      { standalone: false },
    ),
    true,
  );
  assert.equal(
    detectStandalone(
      {
        matchMedia: () => ({ matches: false }) as MediaQueryList,
      },
      { standalone: true },
    ),
    true,
  );
  assert.equal(
    detectStandalone(
      {
        matchMedia: () => ({ matches: false }) as MediaQueryList,
      },
      { standalone: false },
    ),
    false,
  );

  assert.equal(consumePwaShortcutAction("?action=new-pdf"), "new-pdf");
  assert.equal(consumePwaShortcutAction("?action=combine"), "combine");
  assert.equal(consumePwaShortcutAction("?action=create-from-files"), "create-from-files");
  assert.equal(consumePwaShortcutAction("?action=unknown"), null);

  type Consumer = (params: { files?: Array<{ getFile: () => Promise<File> }> }) => void;
  let registeredConsumer: Consumer | null = null;
  const opened: string[] = [];
  const ok = initPwaLaunchQueue(
    (files) => {
      for (const f of files) opened.push(f.name);
    },
    {
      launchQueue: {
        setConsumer(cb: Consumer) {
          registeredConsumer = cb;
        },
      },
    },
  );
  assert.equal(ok, true);
  if (!registeredConsumer) assert.fail("expected launchQueue consumer to be registered");
  (registeredConsumer as Consumer)({
    files: [
      { getFile: async () => new File(["%PDF-1.7"], "plan.pdf", { type: "application/pdf" }) },
      { getFile: async () => new File(["png"], "markup.png", { type: "image/png" }) },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(opened, ["plan.pdf", "markup.png"]);
});
