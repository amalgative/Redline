import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  DOCUSIGN_HISTORY_KEY,
  MAX_DOCUSIGN_HISTORY,
  useDocusignHistoryStore,
  type DocusignEnvelopeRecord,
} from "./docusignHistoryStore.ts";

function installMockLocalStorage() {
  const map = new Map<string, string>();
  const mock: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: mock, configurable: true });
  return map;
}

const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  installMockLocalStorage();
  useDocusignHistoryStore.getState().reloadFromStorage();
});

afterEach(() => {
  if (origDesc) {
    Object.defineProperty(globalThis, "localStorage", origDesc);
  }
});

function makeRecord(id: string, sentAt = 1000): DocusignEnvelopeRecord {
  return {
    envelopeId: id,
    fileName: "A-101.pdf",
    subject: "Please sign A-101.pdf",
    environment: "demo",
    sentAt,
    recipients: [{ name: "Sam", email: "sam@example.com", signInApp: true }],
    captives: [{ index: 0, name: "Sam", email: "sam@example.com" }],
  };
}

test("docusignHistoryStore records, updates status, removes, persists, and caps at 50 entries", () => {
  const store = useDocusignHistoryStore.getState();
  assert.equal(store.envelopes.length, 0);

  store.recordEnvelope(makeRecord("env-1", 100));
  store.recordEnvelope(makeRecord("env-2", 200));
  assert.deepEqual(
    useDocusignHistoryStore.getState().envelopes.map((e) => e.envelopeId),
    ["env-2", "env-1"],
  );

  store.updateStatus("env-1", "completed — Sam: completed", 555);
  const env1 = useDocusignHistoryStore.getState().envelopes.find((e) => e.envelopeId === "env-1");
  assert.equal(env1?.lastStatus, "completed — Sam: completed");
  assert.equal(env1?.lastCheckedAt, 555);

  // Verify persistence round-trip from localStorage
  assert.ok(globalThis.localStorage.getItem(DOCUSIGN_HISTORY_KEY));
  useDocusignHistoryStore.setState({ envelopes: [] });
  useDocusignHistoryStore.getState().reloadFromStorage();
  assert.equal(useDocusignHistoryStore.getState().envelopes.length, 2);

  useDocusignHistoryStore.getState().removeEnvelope("env-2");
  assert.deepEqual(
    useDocusignHistoryStore.getState().envelopes.map((e) => e.envelopeId),
    ["env-1"],
  );

  // Verify MAX_DOCUSIGN_HISTORY cap
  for (let i = 0; i < MAX_DOCUSIGN_HISTORY + 10; i++) {
    useDocusignHistoryStore.getState().recordEnvelope(makeRecord(`env-cap-${i}`, 1000 + i));
  }
  assert.equal(useDocusignHistoryStore.getState().envelopes.length, MAX_DOCUSIGN_HISTORY);
  assert.equal(useDocusignHistoryStore.getState().envelopes[0].envelopeId, `env-cap-${MAX_DOCUSIGN_HISTORY + 9}`);
});
