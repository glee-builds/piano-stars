// Tests for src/sync.js: sync codes, and two devices syncing through a
// stand-in for the family's sync service. Nothing goes over the internet.

import { test } from "node:test";
import assert from "node:assert/strict";
import { WORDS, newCode, cleanCode, createSync } from "../src/sync.js";
import { mergeState } from "../src/merge.js";
import { newWeek, startDay, toggleItem } from "../src/week.js";
import { awardFinish } from "../src/rewards.js";

const EMPTY = { week: null, lastItems: [], stars: 0, owned: {}, history: [], goal: 3, prize: null, scene: [] };
const started = { ...EMPTY, week: newWeek(["Scales", "Minuet"], "2026-12-01") };

function practice(state, date, itemIds) {
  let week = startDay(state.week, date);
  for (const id of itemIds) week = toggleItem(week, date, id);
  return { ...state, ...awardFinish(week, date, state.stars, state.goal) };
}

test("there are 256 different words, each easy to type", () => {
  assert.equal(WORDS.length, 256);
  assert.equal(new Set(WORDS).size, 256);
  for (const word of WORDS) assert.match(word, /^[a-z]{2,10}$/);
});

test("a code is four words, and typing it loosely still works", () => {
  assert.equal(newCode(new Uint8Array([0, 1, 2, 255])), `acorn-apple-arrow-${WORDS[255]}`);
  assert.equal(cleanCode("  Acorn apple, ARROW - zinnia "), "acorn-apple-arrow-zinnia");
  assert.equal(cleanCode("acorn apple arrow"), null);
  assert.match(newCode(), /^[a-z]+(-[a-z]+){3}$/);
});

// The service, in memory: GET and PUT of { data }. `down` makes every call fail.
function fakeService() {
  const copies = new Map();
  const service = {
    copies, down: false, calls: 0,
    async fetch(url, { method = "GET", body } = {}) {
      service.calls += 1;
      if (service.down) throw new TypeError("Failed to fetch");
      const key = new URL(url).pathname;
      if (method === "GET") {
        const saved = copies.has(key) ? JSON.parse(copies.get(key)) : { data: null, saved: null };
        return { status: 200, ok: true, json: async () => saved };
      }
      copies.set(key, JSON.stringify({ data: JSON.parse(body).data, saved: "now" }));
      return { status: 200, ok: true, json: async () => ({ saved: "now" }) };
    },
  };
  return service;
}

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function device(service, state = EMPTY) {
  const me = { state, writes: 0 };
  me.sync = createSync({
    app: "piano-stars",
    key: "piano-stars.sync",
    read: () => me.state,
    write: (data) => { me.state = data; me.writes += 1; },
    merge: mergeState,
    fetch: service.fetch,
    storage: memoryStorage(),
    url: "https://sync.test",
  });
  return me;
}

test("sync is off until turned on, and sends nothing", async () => {
  const service = fakeService();
  const ipad = device(service, practice(started, "2026-12-01", [1]));
  assert.equal(ipad.sync.code(), null);
  assert.equal(await ipad.sync.syncNow(), "off");
  assert.equal(service.calls, 0);
});

test("the app deleted and added again gets everything back with the code", async () => {
  const service = fakeService();
  const ipad = device(service, practice(started, "2026-12-01", [1, 2]));
  assert.equal(await ipad.sync.turnOn("maple-otter-cloud-river"), "synced");
  assert.equal(ipad.writes, 0);
  assert.ok(service.copies.has("/v1/piano-stars/maple-otter-cloud-river"));

  const fresh = device(service);
  assert.equal(await fresh.sync.turnOn(cleanCode("Maple otter cloud river")), "synced");
  assert.deepEqual(fresh.state, ipad.state);
});

test("two devices that practiced offline both keep everything", async () => {
  const service = fakeService();
  const ipad = device(service, started);
  const phone = device(service);
  await ipad.sync.turnOn("maple-otter-cloud-river");
  await phone.sync.turnOn("maple-otter-cloud-river");
  assert.deepEqual(phone.state, ipad.state);

  service.down = true;
  ipad.state = practice(ipad.state, "2026-12-01", [1, 2]);
  phone.state = practice(phone.state, "2026-12-02", [1]);
  assert.equal(await ipad.sync.syncNow(), "offline");

  service.down = false;
  await ipad.sync.syncNow();
  await phone.sync.syncNow();
  await ipad.sync.syncNow();
  assert.deepEqual(ipad.state, phone.state);
  assert.equal(ipad.state.week.days.length, 2);
  assert.equal(ipad.state.stars, 4 + 1); // 2 checks + 2 for all of them, and 1
  const calls = service.calls;
  await ipad.sync.syncNow();
  assert.equal(service.calls, calls + 1); // nothing new: a read, and no save
});
