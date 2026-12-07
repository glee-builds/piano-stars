// Puts two devices' saved Piano Stars together, for sync (src/sync.js).
// Nothing here touches the page, so it can be tested with `node --test`.
//
// mergeState(theirs, mine): `theirs` is the copy saved on the sync service,
// `mine` is this device's. Nothing either one has is lost:
//   - Past weeks: every week from both. If both have the same week, the one
//     with more practice days is kept.
//   - This week: practice days from both, day by day. A checkmark on either
//     device stays checked, a finished day stays finished, an opened gift
//     stays opened, and an extra golden gift is kept.
//   - A week one device put away ("Start a new week") is put away on both,
//     with any practice the other device added to it.
//   - Stickers: every sticker from both, with the better look of the two
//     (rainbow, then shiny, then plain).
//   - Stars: the bigger total, plus the stars for any practice only the other
//     device had.
//   - Choices rather than progress (the weekly goal, the prize, the scene and
//     its picture, a changed list, the holiday switches) can't be added
//     together, so the one changed last wins. When each is changed, the time
//     goes in `stamps` (see `update` in src/app.js).
//
// merge(x, x) gives back x unchanged, so syncing twice changes nothing.

import { summarize } from "./history.js";
import { DEFAULT_GOAL } from "./week.js";
import { ALBUM_FULL_STARS } from "./rewards.js";

// Choices kept whole, with the time each was last changed in `stamps`.
export const STAMPED = ["goal", "prize", "scene", "backdrop"];

const stampOf = (copy, key) => (copy.stamps && copy.stamps[key]) || 0;

// True when a choice was never really made: nothing to lose by replacing it.
const isBlank = (value) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);

// Which copy's choice for `key` wins: the one changed last. When neither has
// a time (saved before sync), the saved copy wins, unless it has nothing.
function winner(theirs, mine, key, read = (copy) => copy[key]) {
  const t = stampOf(theirs, key);
  const m = stampOf(mine, key);
  if (t !== m) return m > t ? mine : theirs;
  return isBlank(read(theirs)) && !isBlank(read(mine)) ? mine : theirs;
}

// ---------- Weeks ----------

// A week is known by the day it started and how many earlier weeks started on
// that same day (a list can be put away and a new one started the same day):
// "2026-11-13#0". A past week's key counts the past weeks before it; the
// current week's key counts all of that device's past weeks.
const keyOf = (startedOn, n) => `${startedOn}#${n}`;
const countOn = (history, startedOn) => history.filter((past) => past.startedOn === startedOn).length;
const weekKey = (copy) => copy.week && keyOf(copy.week.startedOn, countOn(copy.history, copy.week.startedOn));

function keyedHistory(history) {
  const seen = {};
  return history.map((past) => {
    const n = seen[past.startedOn] || 0;
    seen[past.startedOn] = n + 1;
    return [keyOf(past.startedOn, n), past];
  });
}

const sortByKey = (a, b) => {
  const [dayA, nA] = a.split("#");
  const [dayB, nB] = b.split("#");
  return dayA === dayB ? Number(nA) - Number(nB) : dayA.localeCompare(dayB);
};

// The same past week from two devices. Its practice days are joined (from the
// day-by-day log, which weeks put away before the log was added don't have);
// otherwise the one with more practice days is kept. The holiday switch comes
// from the device that flipped one last.
function pickPast(a, b, holidayFrom) {
  let kept = b.days > a.days ? b : a;
  if (a.log && b.log) {
    const lines = new Map(a.log.map((line) => [line.date, line]));
    for (const line of b.log) {
      const have = lines.get(line.date);
      if (!have || line.checked > have.checked || line.stars > have.stars) lines.set(line.date, line);
    }
    const log = [...lines.values()].sort((x, y) => x.date.localeCompare(y.date));
    if (JSON.stringify(log) !== JSON.stringify(kept.log)) {
      const days = Math.max(log.length, a.days, b.days);
      kept = { ...kept, log, days, met: days >= kept.goal };
    }
  }
  const holiday = holidayFrom === "mine" ? b.holiday : a.holiday;
  return kept.holiday === holiday ? kept : { ...kept, holiday };
}

// A day's checks moved to another copy of the list, matching items by their
// words. Checks for items that aren't on that list are dropped.
function moveChecks(day, fromItems, toItems) {
  const words = new Map(fromItems.map((item) => [item.id, item.text]));
  const ids = new Map();
  for (const item of toItems) if (!ids.has(item.text)) ids.set(item.text, item.id);
  const done = [...new Set(day.done.map((id) => ids.get(words.get(id))).filter((id) => id !== undefined))];
  return { ...day, done };
}

const opened = (gift) => Boolean(gift.stickerId || gift.empty);

// The same practice day from two devices.
function mergeDay(a, b) {
  if (!b) return a;
  if (!a) return b;
  const day = { ...b, ...a };
  day.done = [...a.done, ...b.done.filter((id) => !a.done.includes(id))];
  day.finished = Boolean(a.finished || b.finished);
  if (a.stars !== undefined || b.stars !== undefined) day.stars = Math.max(a.stars || 0, b.stars || 0);
  if (a.gifts || b.gifts) {
    const ga = a.gifts || [];
    const gb = b.gifts || [];
    const [long, short] = ga.length >= gb.length ? [ga, gb] : [gb, ga];
    day.gifts = long.map((gift, i) => (opened(gift) || !short[i] || !opened(short[i]) ? gift : short[i]));
  }
  return day;
}

// The same week from two devices. The list comes from the device that
// changed it last; the other device's checks are moved onto it.
function mergeWeek(t, m, listFrom, holidayFrom) {
  const [base, other] = listFrom === "mine" ? [m, t] : [t, m];
  const same = JSON.stringify(base.items) === JSON.stringify(other.items);
  const fix = (week) => (week === base || same ? week.days : week.days.map((day) => moveChecks(day, week.items, base.items)));
  const tDays = fix(t);
  const mDays = fix(m);
  const dates = [...new Set([...tDays, ...mDays].map((day) => day.date))].sort();
  const days = dates.map((date) => mergeDay(tDays.find((day) => day.date === date), mDays.find((day) => day.date === date)));

  const week = { ...m, ...t, items: base.items, days };
  if (t.goldenGiven !== undefined || m.goldenGiven !== undefined) week.goldenGiven = Boolean(t.goldenGiven || m.goldenGiven);
  const holiday = (holidayFrom === "mine" ? m : t).holiday;
  if (holiday === undefined) delete week.holiday;
  else week.holiday = holiday;
  return week;
}

// ---------- Stars ----------

// Where a copy's stars came from: each practice day's stars, and the bonus
// for gifts opened when the album was full, keyed by week and date.
function starRecords(copy) {
  const records = new Map();
  for (const [key, past] of keyedHistory(copy.history)) {
    for (const line of past.log || []) records.set(`${key}|${line.date}`, line.stars || 0);
  }
  if (copy.week) {
    const key = weekKey(copy);
    let empties = 0;
    for (const day of copy.week.days) {
      records.set(`${key}|${day.date}`, day.stars || 0);
      empties += (day.gifts || []).filter((gift) => gift.empty).length;
    }
    records.set(`${key}|full-album`, empties);
  }
  return records;
}

// ---------- Everything ----------

export function mergeState(theirs, mine) {
  const t = { history: [], owned: {}, scene: [], lastItems: [], stars: 0, week: null, ...theirs };
  const m = { history: [], owned: {}, scene: [], lastItems: [], stars: 0, week: null, ...mine };
  const holidayFrom = winner(t, m, "holiday", () => undefined) === m ? "mine" : "theirs";
  const listFrom = stampOf(m, "list") > stampOf(t, "list") ? "mine" : "theirs";

  const result = { ...m, ...t };
  for (const key of STAMPED) {
    const from = winner(t, m, key);
    if (from[key] === undefined) delete result[key];
    else result[key] = from[key];
  }
  const goal = result.goal || DEFAULT_GOAL;

  // Past weeks from both devices.
  const past = new Map(keyedHistory(t.history));
  for (const [key, entry] of keyedHistory(m.history)) {
    past.set(key, past.has(key) ? pickPast(past.get(key), entry, holidayFrom) : entry);
  }

  // This week. The same week on both is merged. Otherwise the older one was put
  // away on one device (or both started a week while apart), so it goes with
  // the past weeks; so does the newer one if the other device put it away.
  const tKey = weekKey(t);
  const mKey = weekKey(m);
  let weeks;
  if (tKey && tKey === mKey) weeks = [[tKey, mergeWeek(t.week, m.week, listFrom, holidayFrom)]];
  else weeks = [[tKey, t.week], [mKey, m.week]].filter(([key]) => key).sort((a, b) => sortByKey(a[0], b[0]));
  let week = null;
  weeks.forEach(([key, w], i) => {
    if (i === weeks.length - 1 && !past.has(key)) { week = w; return; }
    const summary = summarize(w, goal);
    past.set(key, past.has(key) ? pickPast(past.get(key), summary, "theirs") : summary);
  });
  result.week = week;
  result.history = [...past.keys()].sort(sortByKey).map((key) => past.get(key));
  // The last list put away (offered again when a new list is made): from the
  // device that put a week away last.
  const lastPut = (copy) => keyedHistory(copy.history).map(([key]) => key).pop() || "";
  const later = sortByKey(lastPut(m) || "0#0", lastPut(t) || "0#0");
  result.lastItems = later > 0 || (later === 0 && isBlank(t.lastItems)) ? m.lastItems : t.lastItems;

  // Stickers from both.
  const rank = (sticker) => (sticker.rainbow ? 2 : sticker.shiny ? 1 : 0);
  const owned = { ...t.owned };
  for (const [id, sticker] of Object.entries(m.owned)) {
    owned[id] = owned[id] && rank(owned[id]) >= rank(sticker) ? owned[id] : sticker;
  }
  result.owned = owned;

  // Stars: the bigger total, plus what only the other device earned.
  const base = m.stars > t.stars ? m : t;
  const had = starRecords(base);
  let extra = 0;
  for (const [key, count] of starRecords(result)) {
    const more = count - (had.get(key) || 0);
    if (more > 0) extra += key.endsWith("|full-album") ? more * ALBUM_FULL_STARS : more;
  }
  result.stars = base.stars + extra;

  // The newest time for each choice.
  const stamps = { ...m.stamps, ...t.stamps };
  for (const [key, time] of Object.entries(m.stamps || {})) stamps[key] = Math.max(time, stampOf(t, key));
  if (Object.keys(stamps).length) result.stamps = stamps;
  else delete result.stamps;
  return result;
}
