import { test } from "node:test";
import assert from "node:assert/strict";
import { resetPwaForTest, usePwaStore, watchServiceWorkerRegistration } from "./pwaStore.ts";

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
