// screens.mjs: open every screen in a real browser and check it draws.
//
// The other tests check the rules (stars, gifts, weeks). This one checks the
// screens. It starts the app in headless Chrome and goes through it the way
// the player does, by tapping buttons: start a week, check things off, finish,
// open the gifts, then the album, the scene, history, adding a missed day, a
// new week, and the grown-ups area. It does this at iPad size (upright and
// sideways) and at phone size, and fails if a screen doesn't draw, logs an
// error, or is wider than the screen.
//
// It always plays the same date (2026-11-13, a Friday), so it gives the same
// result every day. (The browser part at the top is shared with Duck Pond's.)
//
// Run it with:  node tests/screens.mjs
// It needs Google Chrome (GitHub's test computers have it) and nothing else.
// It is not a *.test.js file, so "node --test" doesn't run it.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_STICKERS } from "../data/stickers.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SIZES = {
  "iPad upright": { width: 820, height: 1180 },
  "iPad sideways": { width: 1180, height: 820 },
  "phone": { width: 375, height: 667 },
};
const FIRST_DAY = [2026, 10, 13]; // year, month (0 = January), day
const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

// ---------- A tiny web server for the app's files ----------

const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
  const file = join(ROOT, path.endsWith("/") ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(body);
  } catch {
    response.writeHead(404).end("not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---------- Start Chrome and talk to it ----------

const chromePath = [
  process.env.CHROME,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
  "/opt/pw-browsers/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));
if (!chromePath) {
  console.error("Could not find Google Chrome. Set CHROME to its path.");
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), "piano-stars-screens-"));
const chrome = spawn(chromePath, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--no-sandbox", "about:blank",
]);
const wsUrl = await new Promise((resolve, reject) => {
  let text = "";
  chrome.stderr.on("data", (chunk) => {
    text += chunk;
    const found = text.match(/DevTools listening on (ws:\/\/\S+)/);
    if (found) resolve(found[1]);
  });
  chrome.on("exit", () => reject(new Error(`Chrome stopped early:\n${text}`)));
  setTimeout(() => reject(new Error("Chrome did not start in 20 seconds")), 20000);
});

const socket = new WebSocket(wsUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let nextId = 1;
const waiting = new Map();
const listeners = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id && waiting.has(message.id)) {
    const { resolve, reject } = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  } else {
    for (const listener of listeners) listener(message);
  }
};
/** Send Chrome a command and wait for its answer. */
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  waiting.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
await page("Page.enable");
await page("Runtime.enable");
// Less motion: gifts open at once, with no wait for the lid.
await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

// Every page thinks today is the first day, at 10 in the morning.
{
  const [year, month, day] = FIRST_DAY;
  const source = `(() => {
    const Real = Date;
    const shift = new Real(${year}, ${month}, ${day}, 10).getTime() - Real.now();
    window.Date = class extends Real {
      constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
      static now() { return Real.now() + shift; }
    };
  })();`;
  await page("Page.addScriptToEvaluateOnNewDocument", { source });
}

// Errors the page logs or throws.
let errors = [];
listeners.push((message) => {
  if (message.method === "Runtime.exceptionThrown") {
    const details = message.params.exceptionDetails;
    errors.push(details.exception?.description || details.text);
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
    errors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(" "));
  }
});

/** Run JavaScript in the page and get its value back. */
async function evaluate(expression) {
  const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until `test` (JavaScript) is true in the page. */
async function waitFor(test, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try { if (await evaluate(`Boolean(${test})`)) return true; } catch { /* still loading */ }
    await sleep(100);
  }
  return false;
}

/** Open the app fresh with `saved` as its saved data (null: a new player). */
async function start(saved) {
  await page("Page.navigate", { url: `${origin}/` });
  await waitFor("document.readyState === 'complete'");
  await evaluate(`(() => {
    localStorage.clear();
    ${saved ? `localStorage.setItem("piano-practice-v1", ${JSON.stringify(JSON.stringify(saved))});` : ""}
  })()`);
  errors = [];
  await page("Page.reload");
  await waitFor("document.querySelector('#app h1')");
}

/** Tap the button whose words include `words` (the first one shown). */
const tap = (words) => evaluate(`(() => {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent.includes(${JSON.stringify(words)}));
  if (!found) throw new Error("No button with the words: " + ${JSON.stringify(words)});
  found.click();
})()`);

// ---------- The checks ----------

const problems = [];
let checked = 0;
let size = "";

/** Check the screen showing now: its heading includes `heading`, no errors, nothing wider than the screen. */
async function look(label, heading) {
  checked++;
  const drawn = await waitFor(`[...document.querySelectorAll("#app h1, #app h2")].some((h) => h.textContent.includes(${JSON.stringify(heading)}))`, 30);
  const wide = await evaluate("document.documentElement.scrollWidth - window.innerWidth");
  const problem = !drawn ? `no heading "${heading}"`
    : errors.length ? `error: ${errors.join(" | ")}`
    : wide > 1 ? `${wide}px wider than the screen`
    : "";
  if (problem) problems.push(`${size}, ${label}: ${problem}`);
  errors = [];
}

/** One walk through the whole app, the way the player goes. */
async function walk() {
  await start(null);
  await look("home, first time", "Start your first week");

  await tap("Add this week's list");
  await look("this week's list", "This week's list");
  await evaluate(`(() => {
    const box = document.getElementById("list-box");
    box.value = "C major scale, hands together\\nMinuet, bars 1 to 8, slowly\\nTheory book page 14";
    box.dispatchEvent(new Event("input"));
  })()`);
  await tap("Make my checklist");
  await look("home with a week", "This week's practice");

  await tap("Start today's practice");
  await look("practice", "Today's practice");
  for (let i = 0; i < 3; i++) await evaluate(`document.querySelector(".box-tap:not(.box-on)").click()`);
  await tap("Finish practice");
  await look("finished", "You did everything on your list!");

  await tap("Open your gift");
  await look("a gift", "A big gift");
  await evaluate(`document.querySelector(".gift-button").click()`);
  await look("the gift opened", "");
  await tap("Done");
  await look("home after a gift", "This week's practice");

  await tap("Change the list");
  await look("change the list", "Change the list");
  await tap("Cancel");

  await tap("Stickers");
  await look("sticker album", "Sticker album");
  await tap("Home");

  await tap("My scene");
  await look("my scene", "My sticker scene");
  await tap("Home");

  await tap("Start a new week");
  await look("start a new week", "Start a new week");
  await tap("Keep this week");

  await tap("History");
  await look("history, first week", "Practice history");
  await tap("Home");

  await tap("For my teacher");
  await look("for my teacher, first week", "The list");
  await tap("Home");

  // The grown-ups area opens after holding its button for 3 seconds.
  await evaluate(`document.querySelector(".hold").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }))`);
  await sleep(3200);
  await look("grown-ups area", "Grown-ups");
}

// A player who has been using the app: a week that started three days ago
// with one practice, and two weeks put away.
const PLAYED = {
  week: {
    startedOn: "2026-11-10",
    items: [{ id: 1, text: "C major scale" }, { id: 2, text: "Minuet, bars 1 to 8" }],
    days: [{ date: "2026-11-10", done: [1, 2], finished: true, stars: 4, gifts: [{ kind: "big", stickerId: "space-rocket", shiny: true }] }],
  },
  lastItems: ["C major scale", "Minuet, bars 1 to 8"],
  stars: 30,
  owned: { "space-rocket": { shiny: true } },
  history: [
    { startedOn: "2026-10-27", days: 3, goal: 3, met: true, holiday: false, items: ["G major scale"], log: [] },
    { startedOn: "2026-11-03", days: 2, goal: 3, met: false, holiday: false, items: ["G major scale"], log: [{ date: "2026-11-04", checked: 1, of: 1, stars: 3 }] },
  ],
  goal: 3,
  prize: { text: "Ice cream trip", need: 4, base: 0 },
  scene: [],
};

/** The same app, for a player with a few weeks behind them. */
async function walkPlayed() {
  await start(PLAYED);
  await look("home, played", "This week's practice");
  await tap("History");
  await look("history with past weeks", "Practice history");
  await tap("Add a day you missed");
  await look("add a day", "Add a day you missed");
  await tap("Home");
  await tap("Stickers");
  await look("album with a sticker", "Sticker album");
  await tap("Home");
  await tap("For my teacher");
  await look("for my teacher, played", "Practice since Tue, Nov 10");
  if (process.env.SHOTS) {
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    (await import("node:fs")).writeFileSync(`${process.env.SHOTS}/teacher-${size.replace(/ /g, "-")}.png`, Buffer.from(data, "base64"));
  }
  await tap("Home");
}

// A full album: every sticker, some shiny, some rainbow, and a gift waiting.
// The gift makes a sticker shiny, and the album shows all three looks.
const FULL = {
  ...PLAYED,
  week: {
    ...PLAYED.week,
    days: [{ ...PLAYED.week.days[0], gifts: [{ kind: "small", stickerId: null }] }],
  },
  owned: Object.fromEntries(ALL_STICKERS.map((s, i) => [s.id, { shiny: i % 3 > 0, ...(i % 3 === 2 && { rainbow: true }) }])),
};

async function walkFullAlbum() {
  await start(FULL);
  await tap("Open your gift");
  await look("a gift with a full album", "A gift");
  await evaluate(`document.querySelector(".gift-button").click()`);
  await look("a sticker turns shiny", "");
  const said = await evaluate(`document.querySelector(".reveal-card .label")?.textContent`);
  if (said !== "Your sticker is shiny now") problems.push(`${size}, full album: the gift said "${said}"`);
  await tap("Done");
  await tap("Stickers");
  await look("album with rainbow stickers", "Sticker album");
  const rainbows = await evaluate(`document.querySelectorAll(".sticker-rainbow").length`);
  if (rainbows !== ALL_STICKERS.filter((s, i) => i % 3 === 2).length) problems.push(`${size}, album: ${rainbows} rainbow stickers drawn`);
  if (process.env.SHOTS) {
    const { data } = await page("Page.captureScreenshot", { format: "png" });
    (await import("node:fs")).writeFileSync(`${process.env.SHOTS}/album-${size.replace(/ /g, "-")}.png`, Buffer.from(data, "base64"));
  }
}

for (const [name, viewport] of Object.entries(SIZES)) {
  size = name;
  await page("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: name === "phone" });
  try {
    await walk();
    await walkPlayed();
    await walkFullAlbum();
  } catch (error) {
    problems.push(`${size}: ${error.message.split("\n")[0]}`);
  }
}

// ---------- Done ----------

socket.close();
chrome.kill();
server.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold it */ }

if (problems.length) {
  console.error(`${problems.length} problem(s) in ${checked} screens:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`All ${checked} screens drew, with no errors, at ${Object.keys(SIZES).join(", ")}.`);
process.exit(0);
