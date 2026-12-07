import { test } from "node:test";
import assert from "node:assert/strict";
import { teacherReport } from "../src/teacher.js";

const week = {
  startedOn: "2026-11-10",
  items: [{ id: 1, text: "C major scale" }, { id: 2, text: "Minuet" }, { id: 3, text: "Theory page 14" }],
  days: [
    { date: "2026-11-12", done: [1], finished: true },
    { date: "2026-11-10", done: [1, 2], finished: true },
    { date: "2026-11-13", done: [3], finished: false }, // started, not finished: not counted
  ],
};
const history = [
  { startedOn: "2026-10-27", days: 3, met: true, holiday: false },
  { startedOn: "2026-11-03", days: 1, met: false, holiday: true },
];

test("the report counts finished practices only, oldest first", () => {
  const report = teacherReport(week, history, 3);
  assert.equal(report.practiceDays, 2);
  assert.equal(report.goal, 3);
  assert.deepEqual(report.days, [
    { date: "2026-11-10", checked: 2, of: 3 },
    { date: "2026-11-12", checked: 1, of: 3 },
  ]);
});

test("each item says how many practices it was checked in", () => {
  assert.deepEqual(teacherReport(week, history, 3).items, [
    { text: "C major scale", days: 2 },
    { text: "Minuet", days: 1 },
    { text: "Theory page 14", days: 0 },
  ]);
});

test("last week skips a holiday week, and the streak follows the history rules", () => {
  const report = teacherReport(week, history, 3);
  assert.deepEqual(report.lastWeek, { startedOn: "2026-10-27", days: 3 });
  assert.equal(report.streak, 1);
  assert.equal(teacherReport(week, [], 3).lastWeek, null);
  assert.equal(teacherReport(week, [], 2).streak, 1); // this week reached a goal of 2
});
