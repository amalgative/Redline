import test from "node:test";
import assert from "node:assert/strict";
import { parseStudioBrandBundle, STUDIO_BRAND_BUNDLE_FORMAT, STUDIO_BRAND_BUNDLE_VERSION } from "./studioBrand";

test("parseStudioBrandBundle accepts wrapped bundle and bare object, rejects invalid format/hex", () => {
  const wrapped = JSON.stringify({
    format: STUDIO_BRAND_BUNDLE_FORMAT,
    version: STUDIO_BRAND_BUNDLE_VERSION,
    brand: {
      firmName: "North Studio Architects",
      subtitle: "AIA · Civic",
      primaryAccent: "#1e3a5f",
      secondaryAccent: "#c84b31",
      titleBlockFooter: "Issued for Permit",
    },
  });
  const res = parseStudioBrandBundle(wrapped);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.brand.firmName, "North Studio Architects");
    assert.equal(res.brand.primaryAccent, "#1e3a5f");
  }

  const bare = parseStudioBrandBundle(JSON.stringify({ firmName: "Bare Firm" }));
  assert.equal(bare.ok, true);
  if (bare.ok) assert.equal(bare.brand.primaryAccent, "#2e7d32");

  assert.equal(parseStudioBrandBundle(JSON.stringify({ format: "wrong" })).ok, false);
  assert.equal(parseStudioBrandBundle(JSON.stringify({ primaryAccent: "red" })).ok, false);
  assert.equal(parseStudioBrandBundle("not json").ok, false);
});
