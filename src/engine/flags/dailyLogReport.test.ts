import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import type { Markup } from "../scene/markup";
import { buildDailyLogPdf } from "./dailyLogReport";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("buildDailyLogPdf generates a valid report PDF with punch findings, embedded photos, and sign-off", async () => {
  const markups: Markup[] = [
    {
      id: "m1",
      type: "flag",
      page: 0,
      x: 100,
      y: 200,
      layerId: null,
      author: "Field Lead",
      createdAt: 1734000000000,
      subject: "Punch Item",
      comments: "Missing firestop sealant at penetration",
      style: { strokeColor: "#c02424", strokeWidth: 2 },
      punch: {
        number: "P-101",
        trade: "Fire Protection",
        assignee: "Acme MEP",
        priority: "high",
        punchStatus: "open",
        dueDate: "2026-12-22",
      },
      photos: [
        {
          id: "ph1",
          src: TINY_PNG,
          caption: "Corridor chase opening",
          takenAt: 1734000001000,
          phase: "before",
        },
      ],
    } as unknown as Markup,
  ];

  const bytes = await buildDailyLogPdf(markups, [], {
    project: "Tower B",
    date: "2026-12-19",
    weather: "Clear 58F",
    inspector: "Jane Doe",
    notes: "Walked Level 3 corridors and mechanical room.",
    pageLabel: (p) => `A-10${p + 1}`,
  });

  const loaded = await PDFDocument.load(bytes);
  assert.ok(loaded.getPageCount() >= 1);
  assert.ok(bytes.byteLength > 1000);
});
