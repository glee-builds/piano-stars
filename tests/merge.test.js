// Tests for src/merge.js: two devices' saved Piano Stars put together for sync.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeState } from "../src/merge.js";
import { newWeek, startDay, toggleItem, replaceItems } from "../src/week.js";
import { awardFinish, openGift } from "../src/rewards.js";
import { summarize } from "../src/history.js";

const EMPTY = { week: null, lastItems: [], stars: 0, owned: {}, history: [], goal: 3, prize: null, scene: [] };
const STICKERS = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
const first = () => 0; // always picks the first missing sticker

// A practice: start the day, check these items, finish it, open its gifts.
function practice(state, date, itemIds) {
  let week = startDay(state.week, date);
  for (const id of itemIds) week = toggleItem(week, date, id);
  let { week: w, stars } = awardFinish(week, date, state.stars, state.goal);
  let owned = state.owned;
  const day = w.days.find((d) => d.date === date);
  day.gifts.forEach((_, index) => {
    const result = openGift(w, owned, stars, date, index, STICKERS, first);
    ({ week: w, owned, stars } = result);
  });
  return { ...state, week: w, stars, owned };
}

function putAway(state) {
  return { ...state, lastItems: state.week.items.map((i) => i.text), history: [...state.history, summarize(state.week, state.goal)], week: null };
}

const started = { ...EMPTY, week: newWeek(["Scales", "Minuet", "Sight reading"], "2026-12-01") };

test("merging a copy with itself changes nothing", () => {
  let state = practice(started, "2026-12-01", [1, 2, 3]);
  state = practice(state, "2026-12-03", [1]);
  state = { ...putAway(state), week: newWeek(["Scales"], "2026-12-08"), stamps: { goal: 5 }, scene: [{ key: 1, id: "a", x: 50, y: 50, size: 2 }] };
  assert.deepEqual(mergeState(state, state), state);
  assert.deepEqual(mergeState(EMPTY, EMPTY), EMPTY);
});

test("a new device with nothing gets everything back", () => {
  const saved = practice(started, "2026-12-01", [1, 2]);
  assert.deepEqual(mergeState(saved, EMPTY), saved);
  assert.deepEqual(mergeState(EMPTY, saved), saved);
});

test("practice on two devices in the same week is all kept", () => {
  const ipad = practice(started, "2026-12-01", [1, 2, 3]); // 3 stars + 2 bonus
  const phone = practice(started, "2026-12-02", [1]); // 1 star
  const both = mergeState(ipad, phone);
  assert.deepEqual(both.week.days.map((d) => d.date), ["2026-12-01", "2026-12-02"]);
  assert.ok(both.week.days.every((d) => d.finished));
  assert.equal(both.stars, 6);
  assert.equal(mergeState(phone, ipad).stars, 6);
  // Both devices opened a gift; both stickers are kept.
  assert.equal(Object.keys(both.owned).length, 1); // both picked "a" (shiny on the iPad)
  assert.equal(both.owned.a.shiny, true);
  // Merging again changes nothing.
  assert.deepEqual(mergeState(both, phone), both);
  assert.deepEqual(mergeState(ipad, both), both);
});

test("a sticker keeps its best look from either device: rainbow, then shiny", () => {
  const a = { ...started, owned: { x: { shiny: true, rainbow: true }, y: { shiny: false } } };
  const b = { ...started, owned: { x: { shiny: true }, y: { shiny: true } } };
  for (const both of [mergeState(a, b), mergeState(b, a)]) {
    assert.deepEqual(both.owned.x, { shiny: true, rainbow: true });
    assert.deepEqual(both.owned.y, { shiny: true });
  }
});

test("checks on the same day from both devices are joined", () => {
  const a = { ...started, week: toggleItem(startDay(started.week, "2026-12-01"), "2026-12-01", 1) };
  const b = { ...started, week: toggleItem(startDay(started.week, "2026-12-01"), "2026-12-01", 3) };
  assert.deepEqual(mergeState(a, b).week.days[0].done, [1, 3]);
});

test("an opened gift stays opened, and the golden gift is kept", () => {
  const goal1 = { ...started, goal: 1 };
  let week = startDay(goal1.week, "2026-12-01");
  week = toggleItem(week, "2026-12-01", 1);
  const finished = { ...goal1, ...awardFinish(week, "2026-12-01", 0, 1) };
  const result = openGift(finished.week, {}, finished.stars, "2026-12-01", 0, STICKERS, first);
  const opened = { ...finished, week: result.week, owned: result.owned };
  const both = mergeState(finished, opened);
  const gifts = both.week.days[0].gifts;
  assert.equal(gifts.length, 2);
  assert.equal(gifts[0].stickerId, "a");
  assert.equal(gifts[1].kind, "golden");
  assert.equal(both.week.goldenGiven, true);
});

test("a week put away on one device is put away on both, with the other's practice", () => {
  const ipad = putAway(practice(started, "2026-12-01", [1]));
  const phone = practice(practice(started, "2026-12-01", [1]), "2026-12-04", [2]);
  for (const both of [mergeState(ipad, phone), mergeState(phone, ipad)]) {
    assert.equal(both.week, null);
    assert.equal(both.history.length, 1);
    assert.equal(both.history[0].days, 2);
    assert.deepEqual(both.lastItems, ["Scales", "Minuet", "Sight reading"]);
  }
});

test("a new week on one device puts the old one away on the other", () => {
  const ipad = { ...putAway(practice(started, "2026-12-01", [1])), week: newWeek(["Scales"], "2026-12-08") };
  const phone = practice(started, "2026-12-03", [1, 2]);
  const both = mergeState(ipad, phone);
  assert.equal(both.week.startedOn, "2026-12-08");
  assert.equal(both.history.length, 1);
  assert.equal(both.history[0].days, 2);
  assert.deepEqual(mergeState(phone, ipad), both);
});

test("a list started again on the same day is a different week", () => {
  const redone = { ...putAway(started), week: newWeek(["Scales", "Waltz"], "2026-12-01") };
  assert.deepEqual(mergeState(redone, redone), redone);
  const both = mergeState(started, redone);
  assert.equal(both.history.length, 1);
  assert.deepEqual(both.week.items.map((i) => i.text), ["Scales", "Waltz"]);
});

test("a changed list wins, and checks move to it by their words", () => {
  const checked = { ...started, week: toggleItem(startDay(started.week, "2026-12-01"), "2026-12-01", 2) };
  const edited = { ...started, week: replaceItems(started.week, ["Minuet", "Arpeggios"]), stamps: { list: 1000 } };
  const both = mergeState(checked, edited);
  assert.deepEqual(both.week.items.map((i) => i.text), ["Minuet", "Arpeggios"]);
  const minuet = both.week.items.find((i) => i.text === "Minuet").id;
  assert.deepEqual(both.week.days[0].done, [minuet]);
});

test("past weeks from both devices are all kept, in order", () => {
  const w1 = summarize(newWeek(["A"], "2026-11-17"), 3);
  const w2 = summarize(newWeek(["B"], "2026-11-24"), 3);
  const both = mergeState({ ...EMPTY, history: [w2] }, { ...EMPTY, history: [w1] });
  assert.deepEqual(both.history.map((h) => h.startedOn), ["2026-11-17", "2026-11-24"]);
});

test("choices: the one changed last wins", () => {
  const ipad = { ...EMPTY, goal: 4, prize: { text: "Movie night", need: 5, base: 0 }, stamps: { goal: 100, prize: 300 } };
  const phone = { ...EMPTY, goal: 2, prize: null, scene: [{ key: 1, id: "a", x: 5, y: 5, size: 1 }], stamps: { goal: 200, prize: 100, scene: 50 } };
  const both = mergeState(ipad, phone);
  assert.equal(both.goal, 2);
  assert.equal(both.prize.text, "Movie night");
  assert.equal(both.scene.length, 1);
  assert.deepEqual(both.stamps, { goal: 200, prize: 300, scene: 50 });
});

test("a choice saved before sync is not lost to an empty one", () => {
  const old = { ...EMPTY, scene: [{ key: 1, id: "a", x: 5, y: 5, size: 1 }], backdrop: "space" };
  const both = mergeState(EMPTY, old);
  assert.equal(both.scene.length, 1);
  assert.equal(both.backdrop, "space");
});

test("holiday switches follow the device that flipped one last", () => {
  const past = summarize(newWeek(["A"], "2026-11-17"), 3);
  const on = { ...EMPTY, history: [{ ...past, holiday: true }], stamps: { holiday: 200 } };
  const off = { ...EMPTY, history: [past], stamps: { holiday: 100 } };
  assert.equal(mergeState(off, on).history[0].holiday, true);
  assert.equal(mergeState(on, { ...off, stamps: { holiday: 300 } }).history[0].holiday, false);
});
