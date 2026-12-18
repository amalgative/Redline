import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  DISCIPLINES,
  buildSignoffCoverPdf,
  formatSignoffChatRecord,
  parseSignoffFromChatMessages,
} from "./disciplineSignoff";

describe("Plan Room Discipline Sign-Off Matrix", () => {
  it("encodes and parses latest signoff records per discipline from chat messages", () => {
    const older = formatSignoffChatRecord({
      discipline: "Structural",
      status: "revise",
      by: "SE Lead",
      at: 1000,
    });
    const newer = formatSignoffChatRecord({
      discipline: "Structural",
      status: "approved",
      by: "SE Principal",
      at: 2000,
    });
    const mech = formatSignoffChatRecord({
      discipline: "Mechanical",
      status: "revise",
      by: "HVAC Eng",
      at: 1500,
    });

    const parsed = parseSignoffFromChatMessages([
      { body: "General review note", sender: "a", senderName: "A", at: 500 },
      { body: older, sender: "se", senderName: "SE", at: 1000 },
      { body: mech, sender: "me", senderName: "ME", at: 1500 },
      { body: newer, sender: "se2", senderName: "SE2", at: 2000 },
    ]);

    assert.equal(Object.keys(parsed).length, DISCIPLINES.length);
    assert.equal(parsed.Structural.status, "approved");
    assert.equal(parsed.Structural.by, "SE Principal");
    assert.equal(parsed.Mechanical.status, "revise");
    assert.equal(parsed.Electrical.status, "pending");
  });

  it("builds a valid 1-page Approval Cover Sheet PDF", async () => {
    const records = parseSignoffFromChatMessages([
      {
        body: formatSignoffChatRecord({
          discipline: "Architectural",
          status: "approved",
          by: "Arch Lead",
          at: Date.UTC(2026, 11, 17, 14, 0, 0),
        }),
        sender: "arch",
        senderName: "Arch Lead",
        at: Date.UTC(2026, 11, 17, 14, 0, 0),
      },
    ]);
    const pdfBytes = await buildSignoffCoverPdf({
      projectTitle: "Hospital North Wing",
      fileName: "A-101.pdf",
      records,
    });
    const loaded = await PDFDocument.load(pdfBytes);
    assert.equal(loaded.getPageCount(), 1);
  });
});
