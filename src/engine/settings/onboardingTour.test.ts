import assert from "node:assert/strict";
import { test } from "node:test";
import { ONBOARDING_TRACKS, getOnboardingTrack } from "./onboardingTour";

test("ONBOARDING_TRACKS defines four complete role tracks and resolves fallback cleanly", () => {
  assert.equal(ONBOARDING_TRACKS.length, 4);
  for (const track of ONBOARDING_TRACKS) {
    assert.ok(track.id && track.title && track.rolePresetId);
    assert.ok(track.steps.length >= 3);
    for (const step of track.steps) {
      assert.ok(step.title && step.body && step.tip);
    }
  }
  assert.equal(getOnboardingTrack("field-walk").id, "field-walk");
  assert.equal(getOnboardingTrack("unknown-id").id, ONBOARDING_TRACKS[0]!.id);
  assert.equal(getOnboardingTrack(null).id, ONBOARDING_TRACKS[0]!.id);
});
