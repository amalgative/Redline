import test from "node:test";
import assert from "node:assert/strict";
import { peStampSvgDataUrl, renderPeStampSvg } from "./peStampTemplates";

test("renderPeStampSvg renders circular and rectangular PE seals cleanly with XML escaping", () => {
  const circular = renderPeStampSvg({
    id: "pe-1",
    name: "WA Structural",
    state: "Washington",
    discipline: "Structural & Civil",
    licenseNumber: "PE #45102",
    registrantName: "J. Smith",
    expirationDate: "2028-06-30",
    sealStyle: "circular",
    borderColor: "#1e3a8a",
    includeDateLine: true,
  });
  assert.ok(circular.includes("<circle"));
  assert.ok(circular.includes("STRUCTURAL &amp; CIVIL"));
  assert.ok(circular.includes("PE #45102"));

  const rect = renderPeStampSvg({
    id: "pe-2",
    name: "OR Architect",
    state: "Oregon",
    discipline: "Architect",
    licenseNumber: "AR-9921",
    registrantName: "A. Lee",
    sealStyle: "rectangular",
    borderColor: "#991b1b",
    includeDateLine: false,
  });
  assert.ok(rect.includes("<rect"));
  assert.ok(rect.includes("AR-9921"));
  assert.ok(peStampSvgDataUrl({
    id: "pe-2",
    name: "OR Architect",
    state: "Oregon",
    discipline: "Architect",
    licenseNumber: "AR-9921",
    registrantName: "A. Lee",
    sealStyle: "rectangular",
    borderColor: "#991b1b",
    includeDateLine: false,
  }).startsWith("data:image/svg+xml"));
});
