import { mkdir, readFile, rename, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { sleep } from "./common.js";

const EMPTY = {
  allow: {}, // song key -> { title, artist }
  allowArtists: {}, // artist key -> name
  block: {},
  blockArtists: {},
  found: [], // songs in the Library that the last check picked out
  fresh: {}, // song key -> when it was queued, for songs that weren't in the Library yet
  log: [],
  lists: 0, // goes up when a list changes, so waiting downloads are judged again
  waiting: { rules: null, jobs: {} }, // downloads already judged under these rules
  removing: null, // { done, total, at } while "Remove all" runs
  checkedAt: null,
  last: null,
};

export async function readJson(folder, name, fallback) {
  try {
    return JSON.parse(await readFile(path.join(folder, name), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export async function writeJson(folder, name, value) {
  const target = path.join(folder, name);
  await writeFile(`${target}.tmp`, JSON.stringify(value));
  await rename(`${target}.tmp`, target);
}

export const readState = async (folder) => ({ ...structuredClone(EMPTY), ...(await readJson(folder, "state.json", {})) });

const LOCK_TOO_OLD = 30_000;

/** Aurral can run this plugin in two processes at once, so the lock is a folder that both can see. */
async function withLock(folder, work) {
  const lock = path.join(folder, "state.lock");
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      // Left behind by a process that was stopped. No change takes this long.
      const age = await stat(lock).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
      if (age > LOCK_TOO_OLD) await rmdir(lock).catch(() => {});
      else await sleep(20 + Math.random() * 30);
    }
  }
  try {
    return await work();
  } finally {
    await rmdir(lock).catch(() => {});
  }
}

let queue = Promise.resolve();
/** Runs state changes one at a time, so a download during a check is never lost. */
export function changeState(folder, change) {
  const run = queue.then(() =>
    withLock(folder, async () => {
      const state = await readState(folder);
      const result = await change(state);
      await writeJson(folder, "state.json", state);
      return result;
    }),
  );
  queue = run.catch(() => {});
  return run;
}

const newer = (a, b) => (!a || (b && b.at > a.at) ? b : a);
/** Adds what was looked up to what another process saved meanwhile. */
export function saveSongs(folder, songs) {
  const run = queue.then(() =>
    withLock(folder, async () => {
      for (const [key, saved] of Object.entries(await readJson(folder, "songs.json", {}))) {
        const mine = (songs[key] ??= {});
        // Changed in place, because a lookup may be about to fill it in.
        for (const part of ["label", "lyrics"]) if (newer(mine[part], saved[part]) !== mine[part]) mine[part] = saved[part];
      }
      await writeJson(folder, "songs.json", songs);
    }),
  );
  queue = run.catch(() => {});
  return run;
}

const JOB_TOO_OLD = 2 * 60_000;

/** Runs one job of this name at a time in all processes. Returns null when another one is running. */
async function onlyOne(folder, name, work) {
  const lock = path.join(folder, `${name}.lock`);
  const age = await stat(lock).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
  if (age > JOB_TOO_OLD) await rmdir(lock).catch(() => {});
  try {
    await mkdir(lock);
  } catch (error) {
    if (error.code === "EEXIST") return null;
    throw error;
  }
  // Keeps the lock fresh. A process that is stopped leaves it to grow old.
  const beat = setInterval(() => utimes(lock, new Date(), new Date()).catch(() => {}), 20_000);
  try {
    return await work();
  } finally {
    clearInterval(beat);
    await rmdir(lock).catch(() => {});
  }
}

export const onlyCheck = (folder, work) => onlyOne(folder, "check", work);
export const onlyRemoval = (folder, work) => onlyOne(folder, "remove", work);
