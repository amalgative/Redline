import { test } from "node:test";
import assert from "node:assert/strict";
import { useUpdaterStore } from "./updaterStore.ts";
import type { UpdaterHost, UpdateOffer } from "../updater/core/host.ts";
import { CHECK_INTERVAL_MS } from "../updater/core/policy.ts";

/** A host whose answers the test controls, counting every call. */
function fakeHost(offer: UpdateOffer | null) {
  const calls = { check: 0, download: 0, install: 0 };
  const host: UpdaterHost = {
    isSupported: () => true,
    installSource: () => "windows-installer",
    check: async () => (calls.check++, offer),
    download: async (onProgress) => {
      calls.download++;
      onProgress(5, 10);
      onProgress(10, 10);
    },
    installAndRestart: async () => void calls.install++,
  };
  return { host, calls };
}

test("⚠⚠ the silent check honours the switch and the interval; an explicit one does not wait", async () => {
  const { host, calls } = fakeHost(null);
  useUpdaterStore.getState().setHost(host);
  const t0 = 1_000_000;
  await useUpdaterStore.getState().runCheck(t0, false);
  assert.equal(calls.check, 0, "autoCheck off: the SILENT check must not ask the network");
  await useUpdaterStore.getState().runCheck(t0, true);
  assert.equal(calls.check, 1);
  await useUpdaterStore.getState().runCheck(t0 + 60_000, true);
  assert.equal(calls.check, 1, "within 4 hours the silent check stays quiet");
  await useUpdaterStore.getState().runCheck(t0 + 60_000, false, true);
  assert.equal(calls.check, 2, "Help ▸ Check for Updates… asks now, switch or no switch");
  // ⚠ The interval runs from the LAST check — the explicit one at t0 + 60 s counts.
  await useUpdaterStore.getState().runCheck(t0 + 60_000 + CHECK_INTERVAL_MS - 1, true);
  assert.equal(calls.check, 2, "just under 4 hours after the explicit check: still quiet");
  await useUpdaterStore.getState().runCheck(t0 + 60_000 + CHECK_INTERVAL_MS, true);
  assert.equal(calls.check, 3, "4 hours after the last check the silent check runs again");
});

test("⚠⚠ an offer downloads only when asked, and a finished download is NOT thrown away by another check", async () => {
  const { host, calls } = fakeHost({ version: "0.7.1", notes: "n", bytes: null });
  useUpdaterStore.getState().setHost(host);
  await useUpdaterStore.getState().runCheck(5, true, true);
  assert.equal(useUpdaterStore.getState().stage, "available");
  assert.equal(calls.download, 0, "§5: nothing downloads until the user says so");
  await useUpdaterStore.getState().startDownload();
  assert.equal(useUpdaterStore.getState().stage, "ready");
  assert.equal(useUpdaterStore.getState().bytesDone, 10);
  await useUpdaterStore.getState().runCheck(10, true, true);
  assert.equal(useUpdaterStore.getState().stage, "ready", "Draft's defect: an explicit check reset a finished download");
  assert.equal(calls.install, 0, "§5: never install without consent — only the panel's click calls installAndRestart");
});

test("⚠ a failed check is an error state that still moves lastCheckedMs, so an offline machine does not retry every tick", async () => {
  const host: UpdaterHost = {
    isSupported: () => true,
    check: async () => {
      throw new Error("offline");
    },
    download: async () => {},
    installAndRestart: async () => {},
  };
  useUpdaterStore.getState().setHost(host);
  await useUpdaterStore.getState().runCheck(42, true);
  const s = useUpdaterStore.getState();
  assert.equal(s.stage, "error");
  assert.equal(s.lastCheckedMs, 42);
});
