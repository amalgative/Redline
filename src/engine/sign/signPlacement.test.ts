import { test } from "node:test";
import assert from "node:assert/strict";
import { armSignPlacement, disarmSignPlacement } from "./signPlacement.ts";
import { armFieldPlacement, armedFieldType, disarmFieldPlacement } from "../forms/fieldPlacement.ts";

test("armSignPlacement disarms form field placement cleanly", () => {
  disarmFieldPlacement();
  disarmSignPlacement();

  armFieldPlacement("doc-1", "signature");
  assert.equal(armedFieldType(), "signature");

  armSignPlacement("doc-1");
  assert.equal(armedFieldType(), null, "arming sign placement disarms form field placement");
  disarmSignPlacement();
});
