import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  parseAmsqDto,
  parseIcsSchedule,
  parseScheduleXml,
  parseXerSchedule,
  renderSequenceToPdf,
} from "./sequenceConvert.ts";

test("parseAmsqDto & renderSequenceToPdf convert .amsq schedule with hierarchy, milestones, and Gantt bars", async () => {
  const json = JSON.stringify({
    format: "amsq-sqlite",
    meta: { name: "Terminal Addition Schedule" },
    columns: [
      { id: "c1", system: "taskName", name: "Task Name", type: "text" },
      { id: "c2", system: "start", name: "Start", type: "date" },
      { id: "c3", system: "finish", name: "Finish", type: "date" },
      { id: "c4", system: "duration", name: "Duration", type: "duration" },
      { id: "c5", system: "percentCompleteDuration", name: "% Complete", type: "percent" },
      { id: "c6", system: "critical", name: "Critical", type: "checkbox" },
    ],
    rows: [
      { id: "r1", parentId: null, cells: { c1: "Phase 1 — Foundations", c2: "2026-06-01", c3: "2026-06-20", c4: "15d", c5: 50 } },
      { id: "r2", parentId: "r1", cells: { c1: "Excavate footings", c2: "2026-06-01", c3: "2026-06-10", c4: "8d", c5: 100, c6: true } },
      { id: "r3", parentId: "r1", cells: { c1: "Inspection Complete", c2: "2026-06-20", c3: "2026-06-20", c4: "0d", c5: 0, c6: true } },
    ],
  });
  const model = parseAmsqDto(json, "terminal.amsq");
  assert.equal(model.sourceFormat, "AMSQ");
  assert.equal(model.title, "Terminal Addition Schedule");
  assert.equal(model.tasks.length, 3);
  assert.equal(model.tasks[0]?.isSummary, true);
  assert.equal(model.tasks[1]?.indent, 1);
  assert.equal(model.tasks[2]?.isMilestone, true);

  const bytes = await renderSequenceToPdf(model);
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1);
});

test("parseXerSchedule, parseScheduleXml, and parseIcsSchedule convert interchange schedules cleanly", async () => {
  const xer = [
    "%T\tPROJECT",
    "%F\tproj_short_name",
    "%R\tCIVIC-01",
    "%T\tTASK",
    "%F\ttask_code\ttask_name\ttask_type\ttarget_drtn_hr_cnt\tphys_complete_pct\ttarget_start_date\ttarget_end_date\ttotal_float_hr_cnt",
    "%R\tA1000\tNotice to Proceed\tTT_Mile\t0\t100\t2026-07-01 08:00\t2026-07-01 08:00\t0",
    "%R\tA1010\tSteel Erection\tTT_Task\t80\t25\t2026-07-02 08:00\t2026-07-15 17:00\t0",
    "%E",
  ].join("\n");
  const xerModel = parseXerSchedule(xer, "project.xer");
  assert.equal(xerModel.title, "CIVIC-01");
  assert.equal(xerModel.tasks.length, 2);
  assert.equal(xerModel.tasks[0]?.isMilestone, true);
  assert.equal((await PDFDocument.load(await renderSequenceToPdf(xerModel))).getPageCount(), 1);

  const xml = `
    <Project><Title>Lobby TI</Title><Tasks>
      <Task><UID>1</UID><Name>Rough-In MEP</Name><OutlineLevel>1</OutlineLevel><Start>2026-08-01T08:00:00</Start><Finish>2026-08-12T17:00:00</Finish><Duration>PT80H0M0S</Duration><PercentComplete>40</PercentComplete><Critical>1</Critical></Task>
      <Task><UID>2</UID><Name>Sign-Off</Name><OutlineLevel>2</OutlineLevel><Start>2026-08-12T17:00:00</Start><Finish>2026-08-12T17:00:00</Finish><Duration>PT0H0M0S</Duration><Milestone>1</Milestone></Task>
    </Tasks></Project>`;
  const xmlModel = parseScheduleXml(xml, "lobby.xml");
  assert.equal(xmlModel.tasks.length, 2);
  assert.equal(xmlModel.tasks[1]?.indent, 1);
  assert.equal((await PDFDocument.load(await renderSequenceToPdf(xmlModel))).getPageCount(), 1);

  const ics = [
    "BEGIN:VCALENDAR",
    "X-WR-CALNAME:Field Milestones",
    "BEGIN:VEVENT",
    "UID:m1",
    "SUMMARY:Slab Pour #2",
    "DTSTART:20260910",
    "DTEND:20260912",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const icsModel = parseIcsSchedule(ics, "milestones.ics");
  assert.equal(icsModel.title, "Field Milestones");
  assert.equal(icsModel.tasks.length, 1);
  assert.equal((await PDFDocument.load(await renderSequenceToPdf(icsModel))).getPageCount(), 1);
});
