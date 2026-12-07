// The "For my teacher" page: this week's practice in one look, to show the
// teacher at the lesson. Nothing here touches the page, so it can be tested.
//
// teacherReport(week, history, goal, today) gives:
// {
//   startedOn: "2026-11-10",
//   practiceDays: 2, goal: 3,
//   days: [{ date: "2026-11-10", checked: 2, of: 3 }, ...]   finished practices, oldest first
//   items: [{ text: "C major scale", days: 2 }, ...]         how many practices checked each item
//   lastWeek: { startedOn, days } or null                    the week before, to compare
//   streak: 1                                                weeks in a row that reached the goal
// }

import { finishedDayCount } from "./week.js";
import { weekStreak } from "./history.js";

export function teacherReport(week, history, goal) {
  const finished = week.days.filter((day) => day.finished).sort((a, b) => a.date.localeCompare(b.date));
  const past = [...history].reverse().find((entry) => !entry.holiday) || null;
  return {
    startedOn: week.startedOn,
    practiceDays: finishedDayCount(week),
    goal,
    days: finished.map((day) => ({ date: day.date, checked: day.done.length, of: week.items.length })),
    items: week.items.map((item) => ({
      text: item.text,
      days: finished.filter((day) => day.done.includes(item.id)).length,
    })),
    lastWeek: past && { startedOn: past.startedOn, days: past.days },
    streak: weekStreak(history, week, goal),
  };
}
