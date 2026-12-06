// sync.js: keeps progress the same on every device that has the same sync code.
//
// Off until a grown-up turns it on (the grown-up page). Then the progress is
// still saved on this device first, as always, and a copy goes to the family's
// sync service (a Cloudflare Worker, the pond-sync repo) whenever it changes,
// when the app opens, and when it comes back on screen.
//
// Every sync reads the saved copy, puts it together with this device's progress
// (mergeState in src/merge.js: nothing either one has is lost), keeps the
// result here, and saves it back. So two devices that played offline both keep
// everything, and a device that lost its progress (the home-screen app deleted
// and added again) gets it back by typing in the code.
//
// What is sent: what this app already keeps (the weeks and their practice
// lists, stars, stickers, the scene, the goal and prize). No names. The code is
// four words picked at random, about 4 billion of them, and is the only key,
// so keep it like a house key.
//
// Copied from Duck Pond (the little-pond repo), which Lily Pad Leap and
// Tadpole Tales also copy. A fix in one is copied to the others by hand.

export const SYNC_URL = 'https://pond-sync.glee-builds.workers.dev';
const WAIT = 10000; // ms before a sync gives up (a slow or missing connection)
const SOON = 3000;  // ms after a change before it is sent, so a burst of changes is sent once

// 256 words, so four of them make about 4 billion codes. Short, easy to spell, nothing scary.
export const WORDS = `acorn apple arrow aspen badger bagel bamboo banjo barley basil beach beacon beaver berry birch bison
blossom blue bluebird bobcat bonbon branch breeze brook bubble bucket buffalo bunny butter button cabin cactus camel
candle canoe canyon caramel carrot castle cedar cello cherry chestnut chime cinnamon clover cobalt coconut comet cookie
copper coral cotton cougar coyote crane crayon creek cricket crystal cuckoo cupcake daisy dandy delta desert dingo
dolphin donut dove dragon drum dune eagle ember emerald falcon fable fern ferret fiddle field finch firefly flute forest
fossil fox frog galaxy garden gecko ginger glacier globe goose grape gravel green grove gull hammock harbor hazel heron
hickory hill honey hoop iris island ivory jade jasper jelly jungle kayak kettle kiwi koala lagoon lantern larch lemon
lily lime linen lizard llama lotus lunar magnet mango maple marble meadow melon mint mitten moon moose moss muffin
nectar nest noodle nutmeg oak oasis ocean olive onyx orange orbit orchid osprey otter owl paddle panda pansy papaya
parrot peach peanut pebble pecan pelican penguin pepper petal piano pickle pine planet plum pony poppy prairie pretzel
puddle puffin pumpkin quail quartz quill rabbit raccoon radish rain raven reed ribbon river robin rocket rose ruby
saffron sage salmon sandal sapphire scarf seal shell sierra silver skate sky sloth snow sparrow spruce squash star stone
storm sugar summit sunny swan taco tadpole teal thistle thunder tiger timber toffee topaz tulip tundra turnip turtle
umber valley velvet violet volcano waffle walnut walrus wave whale willow wind winter wombat wren yak yarrow yellow
zebra zephyr zinnia`.split(/\s+/);

/** A new sync code: four random words joined by dashes. `bytes` is for tests. */
export function newCode(bytes = crypto.getRandomValues(new Uint8Array(4))) {
  return Array.from(bytes, (byte) => WORDS[byte % WORDS.length]).join('-');
}

/**
 * A code as typed (any case, spaces, commas or dashes between the words) in its
 * one true form, or null if it isn't four words.
 */
export function cleanCode(text) {
  const words = String(text ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.length !== 4 || words.some((word) => word.length < 2 || word.length > 10)) return null;
  return words.join('-');
}

/**
 * The sync for one app. `app` is the app's name on the service (its repo name),
 * `key` the localStorage key for the code and the last sync time. The app gives:
 *   read()        its progress now
 *   write(data)   take this progress (keep it, save it, draw again)
 *   merge(a, b)   two copies of progress put together
 * Returns { code, turnOn, turnOff, syncNow, soon, lastSynced, onChange }.
 */
export function createSync({ app, key, read, write, merge, fetch = globalThis.fetch?.bind(globalThis), storage = globalThis.localStorage, url = SYNC_URL, now = () => Date.now() }) {
  const watchers = new Set();
  let state = 'idle'; // 'idle', 'syncing', 'offline' (the last try failed)
  let running = null;
  let again = false;
  let timer;

  const saved = () => { try { return JSON.parse(storage.getItem(key)) || {}; } catch { return {}; } };
  const keep = (value) => { try { storage.setItem(key, JSON.stringify(value)); } catch { /* storage is off */ } };
  const tell = () => { for (const watcher of watchers) watcher(); };
  const setState = (next) => { state = next; tell(); };

  async function call(method, code, body) {
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort(), WAIT);
    try {
      return await fetch(`${url}/v1/${app}/${code}`, {
        method,
        signal: stop.signal,
        cache: 'no-store',
        ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } finally {
      clearTimeout(late);
    }
  }

  /** One full sync: read the saved copy, merge, keep it here, save it back. */
  async function once() {
    const code = saved().code;
    if (!code) return 'off';
    const got = await call('GET', code);
    if (!got.ok) throw new Error(`sync read: ${got.status}`);
    const theirs = (await got.json()).data || null; // null: no copy saved yet
    const mine = await read();
    // The saved copy goes first, so its order (of stickers, days) wins and every device ends up the same.
    const both = theirs ? merge(theirs, mine) : mine;
    if (JSON.stringify(both) !== JSON.stringify(mine)) await write(both);
    if (!theirs || JSON.stringify(both) !== JSON.stringify(theirs)) {
      const put = await call('PUT', code, { data: both });
      if (!put.ok) throw new Error(`sync save: ${put.status}`);
    }
    if (saved().code === code) keep({ ...saved(), last: now() });
    return 'synced';
  }

  /** Sync now. Resolves 'synced', 'off' or 'offline'; never rejects. A call during a sync runs once more after it. */
  function syncNow() {
    if (running) { again = true; return running; }
    clearTimeout(timer);
    setState('syncing');
    running = once()
      .then((result) => { setState('idle'); return result; }, () => { setState('offline'); return 'offline'; })
      .finally(() => {
        running = null;
        if (again) { again = false; syncNow(); }
      });
    return running;
  }

  return {
    /** This device's code, or null when sync is off. */
    code: () => saved().code || null,
    /** When this device last synced (ms), or null. */
    lastSynced: () => saved().last || null,
    /** 'idle', 'syncing' or 'offline'. */
    state: () => state,
    /** Turn sync on with `code` (made new if none is given) and sync at once. */
    turnOn(code = newCode()) {
      keep({ code });
      tell();
      return syncNow();
    },
    /** Turn sync off on this device. The progress here and the saved copy both stay. */
    turnOff() {
      try { storage.removeItem(key); } catch { /* storage is off */ }
      clearTimeout(timer);
      tell();
    },
    syncNow,
    /** Sync a little later (after a change), once for a burst of changes. */
    soon() {
      if (!saved().code) return;
      clearTimeout(timer);
      timer = setTimeout(syncNow, SOON);
    },
    /** Call `watcher()` whenever the code, the state or the last sync changes. Returns a function that stops it. */
    onChange(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
  };
}
