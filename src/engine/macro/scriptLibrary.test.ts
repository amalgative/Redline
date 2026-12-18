import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useSettingsStore } from "../../state/settingsStore.ts";
import { parseSettings, SavedHotFolderSchema, SavedMacroSchema } from "../settings/schema.ts";
import { settingsHistory } from "../settings/settingsHistory.ts";
import {
  addMacroStep,
  deleteHotFolderConfig,
  deleteMacroStep,
  deleteSavedMacro,
  duplicateSavedMacro,
  moveMacroStep,
  parseHotFolderLogLines,
  savedHotFolderToConfig,
  savedMacroToMacro,
  savedMacroToWorkflow,
  saveMacroToLibrary,
  updateMacroStepParams,
  updateSavedMacro,
  upsertHotFolderConfig,
} from "./scriptLibrary.ts";
import { hotFolderConfigProblem } from "../batch/hotFolder.ts";

beforeEach(() => {
  settingsHistory.clear();
  useSettingsStore.setState({ settings: parseSettings({}) });
});

test("SavedMacroSchema and SavedHotFolderSchema survive partial corruption in UserSettings", () => {
  const parsed = parseSettings({
    savedMacros: [
      { id: "s1", name: "Good Script", steps: [{ name: "page.rotate", params: { by: 90 } }], continueOnError: true },
      { bad: true },
    ],
    hotFolders: [
      {
        id: "h1",
        name: "Incoming Plans",
        workflowId: "s1",
        watchPath: "/tmp/watch",
        successPath: "/tmp/out",
        processedPath: "/tmp/done",
        errorPath: "/tmp/err",
        logPath: "/tmp/hf.jsonl",
      },
      { id: "" },
    ],
  });
  assert.equal(parsed.savedMacros.length, 1);
  assert.equal(parsed.savedMacros[0].name, "Good Script");
  assert.equal(parsed.savedMacros[0].continueOnError, true);
  assert.equal(parsed.hotFolders.length, 1);
  assert.equal(parsed.hotFolders[0].sweepMs, 10_000);
  assert.equal(SavedMacroSchema.safeParse({ id: "a", name: "A", steps: [{ name: "x" }] }).success, true);
  assert.equal(SavedHotFolderSchema.safeParse({ id: "h", name: "H" }).success, true);
});

test("scriptLibrary CRUD: save, update, move step, delete step, duplicate, delete", () => {
  const saved = saveMacroToLibrary(
    {
      version: 1,
      name: "Stamp & Flatten",
      recordedOn: "2026-12-15T00:00:00Z",
      steps: [
        { name: "page.rotate", params: { by: 90 } },
        { name: "batch.flatten", params: { allowRecovery: true } },
      ],
    },
    { continueOnError: false },
  );
  assert.equal(useSettingsStore.getState().settings.savedMacros.length, 1);
  assert.equal(saved.steps.length, 2);

  moveMacroStep(saved.id, 1, -1);
  assert.equal(useSettingsStore.getState().settings.savedMacros[0].steps[0].name, "batch.flatten");

  deleteMacroStep(saved.id, 0);
  assert.equal(useSettingsStore.getState().settings.savedMacros[0].steps.length, 1);

  updateSavedMacro(saved.id, { name: "Rotate Only", continueOnError: true });
  const updated = useSettingsStore.getState().settings.savedMacros[0];
  assert.equal(updated.name, "Rotate Only");
  assert.equal(updated.continueOnError, true);

  addMacroStep(saved.id, "page.rotate", { by: 180 });
  assert.equal(useSettingsStore.getState().settings.savedMacros[0].steps.length, 2);
  updateMacroStepParams(saved.id, 1, { by: 270 });
  assert.deepEqual(useSettingsStore.getState().settings.savedMacros[0].steps[1]!.params, { by: 270 });

  const dup = duplicateSavedMacro(saved.id);
  assert.ok(dup);
  assert.equal(dup.name, "Rotate Only (Copy)");
  assert.equal(useSettingsStore.getState().settings.savedMacros.length, 2);

  deleteSavedMacro(saved.id);
  assert.equal(useSettingsStore.getState().settings.savedMacros.length, 1);
});

test("hotFolder CRUD & bridge validate cleanly against hotFolderConfigProblem", () => {
  const macro = saveMacroToLibrary({
    version: 1,
    name: "Auto Flatten",
    steps: [{ name: "page.rotate", params: { by: 90 } }],
  });
  const cfg = {
    id: "hf-1",
    name: "Permit Intake",
    workflowId: macro.id,
    watchPath: "/var/folders/watch",
    successPath: "/var/folders/out",
    processedPath: "/var/folders/processed",
    errorPath: "/var/folders/error",
    logPath: "/var/folders/audit.jsonl",
    sweepMs: 5000,
    maxBytes: 100 * 1024 * 1024,
  };
  upsertHotFolderConfig(cfg);
  assert.equal(useSettingsStore.getState().settings.hotFolders.length, 1);

  const wf = savedMacroToWorkflow(macro);
  const problem = hotFolderConfigProblem(savedHotFolderToConfig(cfg), wf, (n) => n === "page.rotate");
  assert.equal(problem, null);
  assert.equal(savedMacroToMacro(macro).version, 1);

  deleteHotFolderConfig("hf-1");
  assert.equal(useSettingsStore.getState().settings.hotFolders.length, 0);
});

test("parseHotFolderLogLines parses JSONL cleanly, newest first, skipping corrupt lines", () => {
  const sample = [
    "",
    JSON.stringify({ v: 1, at: "2026-12-15T10:00:00Z", event: "start", hotFolder: "hf-1" }),
    "{not json",
    JSON.stringify({ v: 1, at: "2026-12-15T10:05:00Z", event: "file", hotFolder: "hf-1", input: "A-101.pdf", verdict: "ok" }),
  ].join("\n");
  const rows = parseHotFolderLogLines(sample);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].input, "A-101.pdf");
  assert.equal(rows[1].event, "start");
});
