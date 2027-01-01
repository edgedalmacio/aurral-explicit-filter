import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { artistKey, baseTitle, DAY, filesRemoved, isAllowed, mainArtist, norm, number, plural, sameArtist, shortId, sleep, songKey } from "./lib/common.js";
import { removeLeftoverFolder } from "./lib/folders.js";
import { aurral, BusyError, DEEZER_GAP, deezerLabel, findLyrics } from "./lib/lookup.js";
import { buildPage, groupSongs, progress } from "./lib/page.js";
import { dropUnneededCopies, emptyRecycleFolder, openRecycleFolder, recycleCopy } from "./lib/recycle.js";
import { changeState, onlyCheck, onlyRemoval, readJson, readState, saveSongs, writeJson } from "./lib/store.js";
import { readTags, songFiles } from "./lib/tags.js";
import { countWords, judge } from "./lib/words.js";

// Aurral ends a scheduled check after 10 minutes and a background action after 30. The rest waits for the next check.
const SCHEDULED_BUDGET = 8 * 60_000;
const ACTION_BUDGET = 25 * 60_000;
// Aurral ends an event after 10 seconds.
const EVENT_BUDGET = 8_000;
const RETRY_AFTER = 30 * DAY;
const MAX_LOG = 100;
const MAX_FAILURES = 5;
const DELETE_TIMEOUT = 120_000;

const readLimits = (settings) => ({
  strong: number(settings.strongLimit, "Strong swear words", 6, 1),
  slurs: number(settings.slurLimit, "Slurs", 2, 1),
  themes: number(settings.themeLimit, "Sexual or drug words", 4, 1),
});

// ---------- Looking songs up ----------

const known = new Map(); // One per data folder, shared by downloads and checks.
async function lookups(dataFolder) {
  if (!known.has(dataFolder)) known.set(dataFolder, readJson(dataFolder, "songs.json", {}));
  return known.get(dataFolder);
}
const saveLookups = async (dataFolder) => saveSongs(dataFolder, await lookups(dataFolder));

const due = (answer, now) => !answer || (answer.value === null && now - answer.at > RETRY_AFTER);

async function lookUpLabel(songs, { title, artist }, now) {
  const song = (songs[songKey(title, artist)] ??= {});
  if (due(song.label, now)) song.label = { value: await deezerLabel(title, artist), at: now };
  return song.label.value;
}

async function lookUpWords(songs, { title, artist }, now) {
  const song = (songs[songKey(title, artist)] ??= {});
  if (due(song.lyrics, now)) {
    const lyrics = await findLyrics(title, artist);
    song.lyrics = { value: lyrics === null ? null : countWords(lyrics), at: now };
  }
  return song.lyrics.value;
}

// ---------- The Library ----------

async function findInLibrary(api, title, artist) {
  const response = await aurral(api, "/library/tracks/queue", {
    method: "POST",
    // With the artist, because a title such as "You" alone finds more than one page of songs.
    body: JSON.stringify({ kind: "tracks", query: `${baseTitle(title)} ${mainArtist(artist)}`, offset: 0, limit: 100 }),
  });
  if (!response.ok) throw new Error(`Aurral answered ${response.status} for the Library`);
  const wanted = norm(baseTitle(title));
  return (await response.json()).tracks.filter((track) => norm(baseTitle(track.title)) === wanted && sameArtist(track.artist, artist));
}

async function filesOf(api, id) {
  const response = await aurral(api, `/library/tracks/${id}/files`);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Aurral answered ${response.status} for a song's file`);
  return (await response.json()).paths ?? [];
}

/** Matches by file, so a wrong tag can never remove another song. */
async function findTrack(api, { path: file, title, artist }) {
  for (const { libraryTrackId: id } of await findInLibrary(api, title, artist)) {
    const paths = await filesOf(api, id);
    if (paths.includes(file)) return { id, paths };
  }
  return null;
}

async function removeFile({ settings, libraryFolder, api }, song, now = Date.now()) {
  const recycle = await openRecycleFolder(settings, libraryFolder);
  const track = await findTrack(api, song);
  if (!track) throw new Error(`Aurral doesn't have "${song.title}" at that place. Scan the Library, then check again`);
  const { id, paths } = track;
  // Aurral removes every copy of a song. One the page didn't mention is never removed.
  const known = filesRemoved([song]);
  if (paths.some((file) => !known.has(file))) throw new Error(`"${song.title}" has other copies that weren't listed. Press Check now, then try again`);
  const copies = [];
  let sent = false;
  let response;
  try {
    if (recycle)
      for (const file of paths) {
        const copy = await recycleCopy(recycle, file, now);
        if (copy) copies.push(copy);
      }
    sent = true;
    response = await aurral(api, `/library/tracks/${id}`, { method: "DELETE", signal: AbortSignal.timeout(DELETE_TIMEOUT) });
  } finally {
    // Without an answer Aurral may still delete the song, so its copy stays.
    if (response || !sent) await dropUnneededCopies(copies);
  }
  if (!response.ok) throw new Error(`Aurral answered ${response.status} and kept "${song.title}"`);
  for (const file of paths)
    await removeLeftoverFolder(path.dirname(file), libraryFolder).catch((error) =>
      console.warn(`Couldn't tidy a folder (${error.code ?? error.name})`),
    );
  return paths;
}

// ---------- New downloads ----------

async function decide({ settings, dataFolder }, track, now) {
  if (isAllowed(await readState(dataFolder), track.title, track.artist)) return { verdict: "fine" };
  const limits = readLimits(settings);
  const songs = await lookups(dataFolder);
  const label = await lookUpLabel(songs, track, now);
  const words = await lookUpWords(songs, track, now);
  return judge({ label, words }, limits);
}

function addToLog(state, track, result, reason, now) {
  const key = songKey(track.title, track.artist);
  const { title, artist } = track;
  state.log = [{ at: now, title, artist, result, reason }, ...state.log.filter((entry) => songKey(entry.title, entry.artist) !== key)].slice(0, MAX_LOG);
}

async function onQueued(input, { jobId, track }, now = Date.now()) {
  const { settings, dataFolder, api } = input;
  const key = songKey(track.title, track.artist);
  // An upgrade of a song you have is not a new song. Those are listed for you to decide.
  const owned = (await findInLibrary(api, track.title, track.artist)).length > 0;
  if (!owned) await changeState(dataFolder, (state) => { state.fresh[key] = now; });
  const { verdict, reason } = await decide(input, track, now);
  if (verdict === "fine") return "fine";
  let result = verdict === "unsure" ? "unsure" : owned ? "owned" : "report";
  if (result === "report" && settings.blockDownloads === true) {
    const response = await aurral(api, `/playlists/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
    // 409: it finished first, so the "finished" event removes it. 404: someone else cancelled it.
    result = response.ok ? "blocked" : ({ 404: "gone", 409: "late" }[response.status] ?? "failed");
    if (result === "failed") console.warn(`Aurral answered ${response.status} and didn't cancel a download`);
  }
  await changeState(dataFolder, (state) => addToLog(state, track, result, reason, now));
  if (result !== "late" && result !== "gone") console.log(`${{ blocked: "Cancelled", report: "Would cancel", unsure: "Can't judge", owned: "Already in the Library", failed: "Couldn't cancel" }[result]}: ${track.artist} - ${track.title} (${reason})`);
  return result;
}

const inLastCheck = async (dataFolder, key) =>
  Object.values(await readJson(dataFolder, "files.json", {})).some((file) => songKey(file.title, file.artist) === key);

async function onFinished(input, { track }, now = Date.now()) {
  if (!track?.title || !track.artist || !track.path) return;
  const { settings, dataFolder } = input;
  const key = songKey(track.title, track.artist);
  const { seen, checkedAt } = await changeState(dataFolder, (state) => {
    const was = Boolean(state.fresh[key]);
    delete state.fresh[key];
    return { seen: was, checkedAt: state.checkedAt };
  });
  if (settings.blockDownloads !== true) return;
  // Only a new song is ever removed without asking. Aurral doesn't report every queued download, so
  // one this plugin didn't see is new when the last check of the whole Library didn't have it.
  if (!seen && (!checkedAt || (await inLastCheck(dataFolder, key)))) return;
  const { verdict, reason } = await decide(input, track, now);
  if (verdict !== "explicit") return;
  let result = "removed";
  for (let attempt = 1; ; attempt += 1) {
    try {
      await removeFile(input, track, now);
      break;
    } catch (error) {
      // Aurral can need a moment to add the new file to its Library.
      if (attempt < 4) { await sleep(1500); continue; }
      console.warn(`Couldn't remove a finished download: ${error.message}`);
      result = "failed";
      break;
    }
  }
  await changeState(dataFolder, (state) => addToLog(state, track, result, reason, now));
}

/** Answers in time, and lets slow lookups finish afterwards. A crash would switch the plugin off. */
async function inTime(work) {
  const safe = work.catch((error) => console.warn(`Couldn't check a download: ${error.message}`));
  await Promise.race([safe, sleep(EVENT_BUDGET)]);
}

/** Aurral sends no event for a single requested song, so the queue itself is read too. */
async function checkWaiting(input, stopAt) {
  const { settings, dataFolder, api } = input;
  const response = await aurral(api, "/playlists/jobs?status=pending");
  if (!response.ok) throw new Error(`Aurral answered ${response.status} for the downloads`);
  const jobs = (await response.json()).filter((job) => !job.upgradeForJobId);
  const { lists, waiting } = await readState(dataFolder);
  const rules = JSON.stringify([readLimits(settings), settings.blockDownloads === true, lists]);
  const before = waiting.rules === rules ? waiting.jobs : {};
  const judged = {};
  let looked = false;
  for (const job of jobs) {
    if (before[job.id]) { judged[job.id] = before[job.id]; continue; }
    if (Date.now() >= stopAt) continue;
    const track = { title: job.trackName, artist: job.artistName };
    looked = true;
    try {
      const result = await onQueued(input, { jobId: job.id, track });
      if (result !== "failed") judged[job.id] = result;
    } catch (error) {
      console.warn(`Couldn't check a waiting download: ${error.message}`);
    }
  }
  if (looked) await saveLookups(dataFolder);
  await changeState(dataFolder, (state) => { state.waiting = { rules, jobs: judged }; });
  const left = jobs.filter((job) => !["blocked", "gone", "late"].includes(judged[job.id]));
  return { waiting: left.length, explicit: left.filter((job) => !["fine", "unsure", undefined].includes(judged[job.id])).length };
}

/** Waiting downloads every time. The whole Library once a day, or until a long first check is done. */
async function scheduled(input) {
  const { checkedAt, last } = await readState(input.dataFolder);
  if (!checkedAt || last?.left || Date.now() - checkedAt >= DAY - 60_000) return void (await check(input, SCHEDULED_BUDGET));
  if (!input.api) throw new Error("Turn on Admin access for this plugin");
  const waiting = await checkWaiting(input, Date.now() + SCHEDULED_BUDGET);
  await changeState(input.dataFolder, (state) => { if (state.last) state.last.waiting = waiting; });
}

// ---------- The check ----------

async function readFiles(dataFolder, libraryFolder) {
  const before = await readJson(dataFolder, "files.json", {});
  const files = {};
  let failed = 0;
  const readOne = async (file) => {
    try {
      const { size, mtimeMs } = await stat(file);
      const old = before[file];
      if (old?.size === size && old.mtimeMs === mtimeMs) { files[file] = old; return; }
      const { lyrics, ...tags } = await readTags(file);
      files[file] = { size, mtimeMs, ...tags, words: lyrics && countWords(lyrics) };
    } catch {
      failed += 1;
    }
  };
  let batch = [];
  for await (const file of songFiles(libraryFolder)) {
    batch.push(readOne(file));
    if (batch.length === 16) { await Promise.all(batch); batch = []; }
  }
  await Promise.all(batch);
  await writeJson(dataFolder, "files.json", files);
  return { files, failed };
}

/** Runs lookups until they are done, time is up, or the service keeps failing. Returns how many are left. */
async function lookUpAll(items, workers, stopAt, lookUp, save) {
  const waiting = items.map((item) => ({ item, tries: 0 }));
  let failures = 0; // in a row, so the service itself is down
  let done = 0;
  let problem = null;
  const worker = async () => {
    while (waiting.length && Date.now() < stopAt && failures < MAX_FAILURES) {
      const entry = waiting.shift();
      try {
        await lookUp(entry.item);
        failures = 0;
        if ((done += 1) % 500 === 0) await save();
      } catch (error) {
        if (error instanceof BusyError) { waiting.unshift(entry); continue; }
        failures += 1;
        // One song that never works must not keep the whole check going. The next daily check tries it again.
        if ((entry.tries += 1) < 3) waiting.push(entry);
        else console.warn(`Skipped ${entry.item.artist} - ${entry.item.title}: ${error.message}`);
        problem = error.message;
        await sleep(DEEZER_GAP * 10);
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  return { left: waiting.length, problem: failures >= MAX_FAILURES ? problem : null };
}

const check = (input, budget) => onlyCheck(input.dataFolder, () => runCheck(input, budget));

async function runCheck(input, budget) {
  const { settings, dataFolder, api } = input;
  if (!api) throw new Error("Turn on Admin access for this plugin");
  const limits = readLimits(settings);
  const now = Date.now();
  const stopAt = now + budget;
  const recycle = await openRecycleFolder(settings, input.libraryFolder).catch((error) => {
    console.warn(error.message);
    return null;
  });
  const waiting = await checkWaiting(input, stopAt);
  const libraryFolder = await realpath(input.libraryFolder);
  const { files, failed } = await readFiles(dataFolder, libraryFolder);
  const songs = await lookups(dataFolder);
  const save = () => saveLookups(dataFolder);

  // Files can have the words of another song saved in them. Without a label to back them up, they are checked online.
  const doubtful = (words) => Boolean(words) && judge({ label: false, words }, limits).verdict === "explicit";

  const tracks = new Map();
  for (const file of Object.values(files)) {
    if (!file.artist) continue;
    const key = songKey(file.title, file.artist);
    const track = tracks.get(key) ?? { title: file.title, artist: file.artist, label: false, missing: false, doubtful: false };
    track.label ||= file.label;
    track.missing ||= !file.words;
    track.doubtful ||= doubtful(file.words);
    tracks.set(key, track);
  }
  const lookUpLyrics = (until) =>
    lookUpAll(
      [...tracks].filter(([key, track]) => {
        const label = songs[key]?.label;
        const needed = track.label || label?.value ? track.missing : label && track.doubtful;
        return needed && due(songs[key]?.lyrics, now);
      }).map(([, track]) => track),
      4, until, (track) => lookUpWords(songs, track, now), save,
    );
  // Songs labelled in their files first, so the list is useful before Deezer has answered for the rest.
  await lookUpLyrics(stopAt);
  const needLabel = [...tracks].filter(([key, track]) => !track.label && due(songs[key]?.label, now)).map(([, track]) => track);
  const labels = await lookUpAll(needLabel, 4, stopAt, (track) => lookUpLabel(songs, track, now), save);
  const lyrics = await lookUpLyrics(stopAt + 60_000);
  await save();
  if (recycle)
    await emptyRecycleFolder(recycle, now).catch((error) => console.warn(`Couldn't empty the recycle folder (${error.code ?? error.name})`));

  const found = [];
  let labelled = 0;
  for (const [file, { title, artist, album, size, label, words }] of Object.entries(files)) {
    const key = songKey(title, artist);
    const looked = songs[key];
    // A label on one copy counts for all of them.
    const marked = label || tracks.get(key)?.label || looked?.label?.value === true;
    if (marked) labelled += 1;
    // Not looked up yet is not the same as "no lyrics found".
    const online = looked?.lyrics;
    // A song without an artist can't be looked up.
    const unsure = Boolean(artist) && !marked && doubtful(words);
    if ((unsure || (marked && !words)) && !online) continue;
    const result = judge({ label: marked, words: (unsure ? online.value ?? words : words ?? online?.value) ?? null }, limits);
    // The path as Aurral knows it, which can go through a link.
    const place = path.join(input.libraryFolder, path.relative(libraryFolder, file));
    if (result.verdict !== "fine") found.push({ id: shortId(place), path: place, title, artist, album, size, verdict: result.verdict, reason: result.reason });
  }
  // Aurral removes every copy of a song at once, so the page says how many there are.
  await lookUpAll(found, 4, stopAt + 90_000, async (song) => {
    song.copies = (await findTrack(api, song))?.paths.filter((file) => file !== song.path) ?? [];
  }, async () => {});

  return changeState(dataFolder, async (state) => {
    // Without songs you allowed or removed while this check ran.
    state.found = found.filter((song) => !isAllowed(state, song.title, song.artist));
    const there = await Promise.all(state.found.map((song) => stat(song.path).then(() => true, (error) => error.code !== "ENOENT")));
    state.found = state.found.filter((_, index) => there[index]);
    for (const [key, at] of Object.entries(state.fresh)) if (now - at > 60 * DAY) delete state.fresh[key];
    state.checkedAt = now;
    state.last = { files: Object.keys(files).length, failed, labelled, left: labels.left + lyrics.left, problem: labels.problem ?? lyrics.problem, waiting };
    const message = `${plural(state.last.files, "song")} checked, ${plural(state.found.filter((song) => song.verdict === "explicit").length, "explicit song")} found${state.last.left ? `. ${plural(state.last.left, "song")} left for the next check` : ""}`;
    console.log(message);
    return { message };
  });
}

// ---------- Buttons ----------

function readChoice(payload) {
  const artist = String(payload?.artist ?? "").trim();
  const title = String(payload?.title ?? "").trim();
  if (!artist) throw new Error("Choose an artist");
  return title
    ? { list: "allow", key: songKey(title, artist), value: { title, artist }, label: title }
    : { list: "allowArtists", key: artistKey(artist), value: mainArtist(artist), label: `everything by ${mainArtist(artist)}` };
}

/** Removes the songs the page listed, in the background. */
async function removeListed(input, pick = () => true) {
  const { dataFolder, payload } = input;
  const result = await onlyRemoval(dataFolder, async () => {
    const songs = groupSongs(await readState(dataFolder)).explicit.filter(pick);
    if (!songs.length) return { message: "Those songs are already gone", refresh: "page" };
    if (payload?.count !== filesRemoved(songs).size) throw new Error(`Nothing was removed, because the list has changed. It now has ${plural(songs.length, "song")}. Reload the page and try again`);
    await changeState(dataFolder, (state) => { state.removing = { done: 0, total: songs.length, at: Date.now() }; });
    try {
      return await removeSongs(input, songs, { showProgress: true });
    } finally {
      await changeState(dataFolder, (state) => { state.removing = null; });
    }
  });
  return result ?? { message: "Already removing songs. Press Refresh to see how far it is", refresh: "page" };
}

async function removeSongs(input, songs, { showProgress = false } = {}) {
  const stopAt = Date.now() + ACTION_BUDGET;
  const gone = new Set();
  const recycled = Boolean(String(input.settings.recycleFolder ?? "").trim());
  let problem = null;
  let failures = 0; // in a row
  for (const song of songs) {
    // Aurral removes every copy of a song at once, so this one can be gone already.
    if (gone.has(song.path)) continue;
    if (Date.now() >= stopAt) { problem = "time is up. Press the button again to continue"; break; }
    try {
      const paths = await removeFile(input, song).catch(async (error) => {
        // Aurral can delete a song and still answer too late.
        if (await stat(song.path).then(() => true, ({ code }) => code !== "ENOENT")) throw error;
        return [song.path];
      });
      failures = 0;
      for (const file of paths) gone.add(file);
      await changeState(input.dataFolder, (state) => {
        state.found = state.found.filter((entry) => !gone.has(entry.path));
        if (showProgress) state.removing = { done: songs.filter((entry) => gone.has(entry.path)).length, total: songs.length, at: Date.now() };
      });
    } catch (error) {
      problem = error.message;
      if ((failures += 1) >= MAX_FAILURES) break;
    }
  }
  const left = songs.filter((song) => !gone.has(song.path)).length;
  if (!gone.size && problem) throw new Error(problem);
  return { message: `${plural(gone.size, "song")} ${recycled ? "moved to the recycle folder" : "deleted"}${problem ? `. ${plural(left, "song")} left: ${problem}` : ""}`, refresh: "page" };
}

export default {
  async test({ settings, libraryFolder, api }) {
    readLimits(settings);
    if (!api) throw new Error("Turn on Admin access for this plugin");
    const recycle = await openRecycleFolder(settings, libraryFolder);
    await deezerLabel("Without Me", "Halsey");
    return { message: `Deezer answers. New explicit downloads are ${settings.blockDownloads === true ? "cancelled" : "only reported"}.${recycle ? " The recycle folder works." : " No recycle folder, so removed songs are deleted for good."}` };
  },
  scheduled,
  async page({ settings, dataFolder, user, page }) {
    if (user?.role !== "admin") return { header: { title: "Explicit Filter" }, sections: [{ type: "text", body: "Only admins can see this page." }] };
    return buildPage(page, await readState(dataFolder), settings);
  },
  actions: {
    async check(input) {
      const result = await check(input, ACTION_BUDGET);
      return { message: result?.message ?? "A check is already running", refresh: "page" };
    },
    async remove(input) {
      const song = (await readState(input.dataFolder)).found.find((entry) => entry.id === input.payload?.id);
      if (!song) throw new Error("That song isn't on the list any more");
      return removeSongs(input, [song]);
    },
    removeAll: (input) => removeListed(input),
    async removeArtist(input) {
      const artist = artistKey(input.payload?.artist);
      if (!artist) throw new Error("Choose an artist");
      return removeListed(input, (song) => artistKey(song.artist) === artist);
    },
    async refresh({ dataFolder }) {
      return { message: progress(await readState(dataFolder), Date.now()) ?? "Nothing is being removed", refresh: "page" };
    },
    async allow({ dataFolder, payload }) {
      const { list, key, value, label } = readChoice(payload);
      await changeState(dataFolder, (state) => { state[list][key] = value; state.lists += 1; });
      return { message: `Always allowing ${label}`, refresh: "page" };
    },
    async forget({ dataFolder, payload }) {
      const { list, key, label } = readChoice(payload);
      await changeState(dataFolder, (state) => { delete state[list][key]; state.lists += 1; });
      return { message: `Took ${label} off the list`, refresh: "page" };
    },
    async clear({ dataFolder }) {
      await changeState(dataFolder, (state) => { state.allow = {}; state.allowArtists = {}; state.lists += 1; });
      return { message: "Nothing is always allowed now", refresh: "page" };
    },
  },
  events: {
    "download.queued": (input) => inTime(input.api && input.track?.title && input.track.artist ? onQueued(input, input) : Promise.resolve()),
    "download.finished": (input) => inTime(input.api ? onFinished(input, input) : Promise.resolve()),
  },
};
