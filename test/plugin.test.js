import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

process.env.EXPLICIT_FILTER_GAP = "0";
const EXPLICIT = Array(6).fill("fuck").join(" ");
let duringDelete = null;
let slowAnswer = false;
let root, library, dataFolder, bin, server, origin, plugin, tracks, labels, lyrics, jobs, cancelled, broken, cancelAnswer, asked, refused, busy;

const flac = (tags) => {
  const parts = Object.entries(tags).map(([key, value]) => { const text = Buffer.from(`${key}=${value}`); const size = Buffer.alloc(4); size.writeUInt32LE(text.length); return Buffer.concat([size, text]); });
  const count = Buffer.alloc(8); count.writeUInt32LE(parts.length, 4);
  const body = Buffer.concat([count, ...parts]);
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length); head[0] = 0x84;
  return Buffer.concat([Buffer.from("fLaC"), Buffer.from([0, 0, 0, 34]), Buffer.alloc(34), head, body]);
};
const atom = (type, ...parts) => { const body = Buffer.concat(parts); const head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4, "latin1"); return Buffer.concat([head, body]); };
const data = (value) => atom("data", Buffer.alloc(8), Buffer.isBuffer(value) ? value : Buffer.from(value));
const m4a = (title, artist, rating, words) => Buffer.concat([atom("ftyp", Buffer.from("M4A ")), atom("moov", atom("udta", atom("meta", Buffer.alloc(4), atom("ilst",
  atom("\xa9nam", data(title)), atom("\xa9ART", data(artist)), atom("rtng", data(Buffer.from([rating]))), ...(words ? [atom("\xa9lyr", data(words))] : [])))))]);
const mp3 = (frames) => {
  const body = Buffer.concat(frames.map(([id, value]) => { const head = Buffer.alloc(10); head.write(id); head.writeUInt32BE(value.length, 4); return Buffer.concat([head, value]); }));
  const size = [21, 14, 7, 0].map((shift) => (body.length >> shift) & 127);
  return Buffer.concat([Buffer.from("ID3"), Buffer.from([3, 0, 0, ...size]), body]);
};
const utf16 = (text) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(text, "utf16le")]);

async function song(title, artist, { label, words, embedded } = {}) {
  const file = path.join(library, artist, "Album", `${title}.flac`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, flac({ TITLE: title, ARTIST: artist, ALBUM: "Album", ...(embedded && { LYRICS: embedded }) }));
  tracks.push({ libraryTrackId: tracks.length + 1, title, artist, album: "Album", file });
  labels[title] = label; lyrics[title] = words;
  return file;
}
const exists = (file) => access(file).then(() => true, () => false);
const input = (settings = {}, extra) => ({ settings, dataFolder, libraryFolder: library, api: { url: `${origin}/api`, key: "k" }, user: { role: "admin" }, ...extra });
const state = async () => JSON.parse(await readFile(path.join(dataFolder, "state.json"), "utf8"));
const found = async () => Object.fromEntries((await state()).found.map((entry) => [entry.title, entry.verdict]));
const queued = (title, artist, settings, jobId = "j1") => plugin.events["download.queued"](input(settings, { jobId, track: { title, artist, album: null } }));
const check = (settings) => plugin.actions.check(input(settings));
const page = async (key = "home", settings = {}, user = { role: "admin" }) => plugin.page(input(settings, { page: key, user }));

/** Presses the button as the page shows it. */
const removeAll = async () => {
  const count = (await page()).header.actions.find((action) => action.id === "removeAll")?.payload.count;
  return plugin.actions.removeAll(input({ recycleFolder: bin }, { payload: { count } }));
};

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "explicit-"));
  library = path.join(root, "music"); dataFolder = path.join(root, "data"); bin = path.join(library, "#recycle");
  await mkdir(bin, { recursive: true }); await mkdir(dataFolder);
  tracks = []; labels = {}; lyrics = {}; jobs = []; cancelled = []; broken = null; cancelAnswer = 200; asked = []; refused = null; busy = 0;
  server = http.createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://x");
    const send = (code, value) => res.writeHead(code).end(JSON.stringify(value));
    asked.push(url.pathname);
    if (broken && url.pathname.startsWith(broken)) return send(500, {});
    if (busy > 0 && url.pathname.startsWith("/lrclib")) { busy -= 1; return send(429, {}); }
    if (refused && url.search.includes(refused)) return send(403, {});
    if (url.pathname === "/deezer/search") {
      const [, artist, title] = url.searchParams.get("q").match(/artist:"(.*)" track:"(.*)"/);
      return send(200, { data: labels[title] === undefined ? [] : [{ title, artist: { name: artist }, explicit_lyrics: labels[title] }] });
    }
    if (url.pathname === "/lrclib/api/search") { const title = url.searchParams.get("track_name"); const words = lyrics[title]; return send(200, words === undefined ? [] : [{ trackName: title, artistName: url.searchParams.get("artist_name"), instrumental: !words, plainLyrics: words || null }]); }
    if (url.pathname === "/api/library/tracks/queue") { const { query } = JSON.parse(body); return send(200, { tracks: tracks.filter((track) => query.split(" ").every((word) => `${track.title} ${track.artist}`.includes(word))), hasMore: false }); }
    if (url.pathname === "/api/playlists/jobs") return send(200, jobs);
    if (url.pathname.endsWith("/cancel")) { cancelled.push(url.pathname.split("/")[4]); return send(cancelAnswer, {}); }
    const track = tracks.find((entry) => String(entry.libraryTrackId) === url.pathname.split("/")[4]);
    if (!track) return send(404, {});
    if (url.pathname.endsWith("/files")) return send(200, { paths: [track.file, ...(track.copies ?? [])] });
    if (req.method === "DELETE") { await duringDelete?.(); for (const file of [track.file, ...(track.copies ?? [])]) await rm(file, { force: true }); tracks = tracks.filter((entry) => entry !== track); return slowAnswer ? res.destroy() : send(200, {}); }
    send(404, {});
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
  process.env.EXPLICIT_FILTER_DEEZER = `${origin}/deezer`;
  process.env.EXPLICIT_FILTER_LRCLIB = `${origin}/lrclib`;
  plugin ??= (await import("../index.js")).default;
});
afterEach(async () => { duringDelete = null; slowAnswer = false; server.closeAllConnections(); await new Promise((done) => server.close(done)); await rm(root, { recursive: true, force: true }); });

test("sorts the Library by label and lyrics, and removes nothing", async () => {
  await song("Graphic", "A", { label: true, words: EXPLICIT });
  await song("One Word", "A", { label: true, words: "fuck this" });
  await song("Silent", "A", { label: true });
  await song("Harmless", "A", { label: false, words: "naked naked naked naked pills pills" });
  await song("Themes", "A", { label: true, words: "sex\nsex cocaine cocaine" });
  await song("In The File", "A", { label: false, embedded: EXPLICIT });
  await plugin.actions.check(input({ blockDownloads: true, recycleFolder: bin }));
  assert.deepEqual(await found(), { Graphic: "explicit", Silent: "unsure", Themes: "explicit", "In The File": "explicit" });
  for (const track of tracks) assert.ok(await exists(track.file));
});
test("reads labels, names and lyrics from FLAC, M4A and MP3 files", async () => {
  const { readTags } = await import("../lib/tags.js");
  const read = async (name, content) => { const file = path.join(root, name); await writeFile(file, content); return readTags(file); };
  assert.deepEqual(await read("a.flac", flac({ title: "T", ARTIST: "A", ITUNESADVISORY: "1", Lyrics: "la" })), { title: "T", artist: "A", album: "", label: true, lyrics: "la" });
  assert.deepEqual(await read("b.m4a", m4a("Té", "A", 1, "la")), { title: "Té", artist: "A", album: "", label: true, lyrics: "la" });
  assert.equal((await read("c.m4a", m4a("T", "A", 2))).label, false, "2 means clean");
  assert.deepEqual(
    await read("d.mp3", mp3([["TIT2", utf16("Té")], ["TPE1", Buffer.from("\0A", "latin1")], ["TXXX", Buffer.from("\0ITUNESADVISORY\x001", "latin1")], ["USLT", Buffer.from("\0eng\0la la", "latin1")]])),
    { title: "Té", artist: "A", album: "", label: true, lyrics: "la la" });
  assert.equal((await read("01 - Nameless.mp3", Buffer.from("not tagged"))).title, "Nameless");
});
test("only reports downloads until blocking is on", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT;
  await queued("Bad", "A", {});
  assert.deepEqual(cancelled, []);
  assert.equal((await state()).log[0].result, "report");
  await queued("Bad", "A", { blockDownloads: true });
  assert.deepEqual(cancelled, ["j1"]);
  const { log } = await state();
  assert.deepEqual(log.map((entry) => entry.result), ["blocked"]);
});
test("leaves mild songs, songs without lyrics and songs you already have", async () => {
  labels.Mild = true; lyrics.Mild = "fuck";
  labels.Silent = true;
  await song("Mine", "A", { label: true, words: EXPLICIT });
  for (const title of ["Mild", "Silent", "Mine"]) await queued(title, "A", { blockDownloads: true });
  assert.deepEqual(cancelled, []);
  assert.deepEqual((await state()).log.map(({ title, result }) => [title, result]), [["Mine", "owned"], ["Silent", "unsure"]]);
});
test("what you always allow wins over labels and lyrics", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT;
  const on = { blockDownloads: true };
  await plugin.actions.allow(input(on, { payload: { artist: "A", title: "Bad (feat. B)" } }));
  await queued("Bad", "A feat. C", on, "allowed");
  await plugin.actions.allow(input(on, { payload: { artist: "N" } }));
  await queued("Bad", "N", on, "artist");
  assert.deepEqual(cancelled, []);
  await plugin.actions.forget(input(on, { payload: { artist: "A", title: "Bad" } }));
  await queued("Bad", "A", on, "again");
  assert.deepEqual(cancelled, ["again"]);
});
test("removes a new song that finished before it could be cancelled", async () => {
  labels.Fast = true; lyrics.Fast = EXPLICIT; cancelAnswer = 409;
  const on = { blockDownloads: true, recycleFolder: bin };
  await queued("Fast", "A", on);
  const file = await song("Fast", "A", { label: true, words: EXPLICIT });
  await plugin.events["download.finished"](input(on, { track: { title: "Fast", artist: "A", path: file } }));
  assert.equal(await exists(file), false);
  assert.equal((await state()).log[0].result, "removed");
  const [day] = (await readdir(path.join(bin, ".aurral-explicit-filter"))).filter((name) => !name.startsWith("."));
  assert.ok(await exists(path.join(bin, ".aurral-explicit-filter", day, "A", "Album", "Fast.flac")));
});
test("never removes a finished upgrade of a song you already had", async () => {
  const file = await song("Mine", "A", { label: true, words: EXPLICIT });
  await queued("Mine", "A", { blockDownloads: true });
  await plugin.events["download.finished"](input({ blockDownloads: true }, { track: { title: "Mine", artist: "A", path: file } }));
  assert.ok(await exists(file));
});
test("Remove recycles one song and tidies its folder", async () => {
  const file = await song("Graphic", "A", { label: true, words: EXPLICIT });
  const other = await song("Graphic", "B", { label: true, words: EXPLICIT });
  await plugin.actions.check(input());
  const { id } = (await state()).found.find((entry) => entry.artist === "A");
  const answer = await plugin.actions.remove(input({ recycleFolder: bin }, { payload: { id } }));
  assert.match(answer.message, /1 song moved to the recycle folder/);
  assert.equal(await exists(path.dirname(path.dirname(file))), false);
  assert.ok(await exists(other));
  await assert.rejects(plugin.actions.remove(input({}, { payload: { id } })), /isn't on the list/);
});
test("removes nothing when the recycle folder can't be used", async () => {
  const file = await song("Graphic", "A", { label: true, words: EXPLICIT });
  await plugin.actions.check(input());
  const [{ id }] = (await state()).found;
  for (const recycleFolder of [path.join(root, "missing"), path.join(library, "A"), library])
    await assert.rejects(plugin.actions.remove(input({ recycleFolder }, { payload: { id } })));
  assert.ok(await exists(file));
});
test("removes nothing when Aurral has another file under that name", async () => {
  const file = await song("Graphic", "A", { label: true, words: EXPLICIT });
  await plugin.actions.check(input());
  tracks[0].file = "/somewhere/else.flac";
  await assert.rejects(plugin.actions.remove(input({}, { payload: { id: (await state()).found[0].id } })), /doesn't have/);
  assert.ok(await exists(file));
});
test("Remove all takes exactly the songs on the explicit list", async () => {
  const gone = [await song("Loud", "A", { label: false, embedded: EXPLICIT }), await song("Graphic", "A", { label: true, words: EXPLICIT })];
  const kept = [await song("Allowed", "A", { label: true, words: EXPLICIT }), await song("Silent", "A", { label: true }), await song("Mild", "A", { label: true, words: "fuck" })];
  await check();
  await plugin.actions.allow(input({}, { payload: { artist: "A", title: "Allowed" } }));
  assert.equal((await removeAll()).message, "2 songs moved to the recycle folder");
  for (const file of gone) assert.equal(await exists(file), false);
  for (const file of kept) assert.ok(await exists(file));
});
test("clears what is allowed, and those songs are judged again", async () => {
  await song("Graphic", "A", { label: true, words: EXPLICIT });
  await plugin.actions.allow(input({}, { payload: { artist: "A" } }));
  await plugin.actions.allow(input({}, { payload: { artist: "B", title: "Other" } }));
  await check();
  assert.deepEqual(await found(), {});
  assert.deepEqual((await page("allowed")).header.actions.map(({ label }) => label), ["Clear list (2)"]);
  await plugin.actions.clear(input());
  assert.equal((await page("allowed")).header.actions, undefined);
  await check();
  assert.deepEqual(await found(), { Graphic: "explicit" });
});
test("an old page never removes songs it didn't show", async () => {
  const file = await song("One", "A", { label: true, words: EXPLICIT });
  await check();
  const { payload } = (await page()).header.actions.find((action) => action.id === "removeAll");
  const added = await song("Two", "A", { label: true, words: EXPLICIT });
  await check();
  await assert.rejects(plugin.actions.removeAll(input({ recycleFolder: bin }, { payload })), /Nothing was removed.*2 songs/);
  await assert.rejects(plugin.actions.removeAll(input({ recycleFolder: bin })), /Nothing was removed/);
  for (const each of [file, added]) assert.ok(await exists(each));
});
test("removes the explicit songs of one artist", async () => {
  const gone = [await song("One", "A", { label: true, words: EXPLICIT }), await song("Two", "A feat. B", { label: true, words: EXPLICIT })];
  const kept = [await song("Mild", "A", { label: true, words: "fuck" }), await song("Other", "AB", { label: true, words: EXPLICIT })];
  await check();
  const { items } = (await page()).sections.find(({ title }) => title === "Explicit songs");
  assert.deepEqual(items.map((item) => [item.title, item.actions[0].label]), [["A", "Remove 2 songs"], ["AB", "Remove 1 song"]]);
  const artist = await page(items[0].destination.page);
  assert.deepEqual(artist.sections[0].items.map(({ title, detail }) => [title, detail]), [["One", "6 strong swear words · Album"], ["Two", "6 strong swear words · Album"]]);
  const { payload } = artist.header.actions[0];
  assert.deepEqual(payload, items[0].actions[0].payload);
  assert.equal((await plugin.actions.removeArtist(input({ recycleFolder: bin }, { payload }))).message, "2 songs moved to the recycle folder");
  for (const file of gone) assert.equal(await exists(file), false);
  for (const file of kept) assert.ok(await exists(file));
  assert.equal((await page(items[0].destination.page)).header.title, "No explicit songs left");
});
test("Remove all handles songs that are on more than one album", async () => {
  const files = [];
  for (let index = 0; index < 7; index += 1) {
    const file = await song(`Twice ${index}`, "A", { embedded: EXPLICIT });
    const copy = path.join(library, "A", "Best Of", path.basename(file));
    await mkdir(path.dirname(copy), { recursive: true });
    await writeFile(copy, await readFile(file));
    tracks.at(-1).copies = [copy];
    files.push(file, copy);
  }
  await check();
  assert.equal((await removeAll()).message, "14 songs moved to the recycle folder");
  for (const file of files) assert.equal(await exists(file), false);
  assert.deepEqual((await state()).found, []);
});
test("Remove all shows how far it is, and runs once at a time", async () => {
  for (const title of ["One", "Two", "Three", "Four"]) await song(title, "A", { embedded: EXPLICIT });
  await check();
  const seen = [];
  let second;
  duringDelete = async () => {
    const { header } = await page();
    seen.push([header.detail, header.actions.some((action) => action.id === "removeAll")]);
    second ??= await removeAll();
  };
  assert.equal((await removeAll()).message, "4 songs moved to the recycle folder");
  assert.deepEqual(seen, [0, 1, 2, 3].map((done) => [`Removing songs: ${done} of 4 done (${done * 25}%)`, false]));
  assert.match(second.message, /^Already removing/);
  assert.equal((await page()).header.detail, undefined);
  assert.equal((await plugin.actions.refresh(input())).message, "Nothing is being removed");
});
test("finds songs with guests, which Aurral lists under every artist", async () => {
  const file = await song("Duet", "Tyler, The Creator", { label: true, words: EXPLICIT });
  tracks.at(-1).artist = "Tyler, The Creator, Guest One, Guest Two";
  await queued("Duet", "Tyler, The Creator", { blockDownloads: true });
  assert.deepEqual(cancelled, [], "a song you already have is never cancelled");
  await queued("Duet", "Tyler", { blockDownloads: true }, "j2");
  await song("Solo", "Tylerson", { label: true, words: EXPLICIT });
  await queued("Solo", "Tyler", { blockDownloads: true }, "other");
  assert.deepEqual(cancelled, ["other"], "a longer name is another artist");
  await check();
  const { id } = (await state()).found.find((entry) => entry.title === "Duet");
  await plugin.actions.remove(input({ recycleFolder: bin }, { payload: { id } }));
  assert.equal(await exists(file), false);
});
test("checks songs already waiting to download, but not upgrades", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT;
  jobs = [{ id: "w1", trackName: "Bad", artistName: "A" }, { id: "w2", trackName: "Bad", artistName: "A", upgradeForJobId: "x" }];
  await plugin.actions.check(input({ blockDownloads: true }));
  assert.deepEqual(cancelled, ["w1"]);
  assert.deepEqual((await state()).last.waiting, { waiting: 0, explicit: 0 }, "a cancelled song isn't waiting any more");
});
test("lyrics saved in a file need a label or LRCLIB to agree", async () => {
  await song("Wrong Words", "A", { label: false, words: "la la la", embedded: EXPLICIT });
  await song("Unknown To Deezer", "A", { words: "la la la", embedded: EXPLICIT });
  await song("Agreed", "A", { label: false, words: EXPLICIT, embedded: EXPLICIT });
  await song("Labelled", "A", { label: true, words: "la la la", embedded: EXPLICIT });
  await song("Only In File", "A", { label: false, embedded: EXPLICIT });
  await check();
  assert.deepEqual(await found(), { Agreed: "explicit", Labelled: "explicit", "Only In File": "explicit" });
});
test("a label on one copy counts for the others, and a song without an artist is still listed", async () => {
  await song("Nobody's", "", { embedded: EXPLICIT });
  await song("Twice", "A", { words: "la la la" });
  const copy = async (folder, tags) => { const file = path.join(library, "A", folder, "Twice.flac"); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, flac({ TITLE: "Twice", ARTIST: "A", ...tags })); };
  await copy("Labelled", { ITUNESADVISORY: "1", LYRICS: EXPLICIT });
  await copy("Unlabelled", { LYRICS: EXPLICIT });
  await check();
  assert.deepEqual((await state()).found.map((entry) => path.relative(library, entry.path)).sort(), ["A/Labelled/Twice.flac", "A/Unlabelled/Twice.flac", "Album/Nobody's.flac"]);
});
test("waits for LRCLIB before listing a song for its saved lyrics alone", async () => {
  await song("Wrong Words", "A", { label: false, words: "la la la", embedded: EXPLICIT });
  broken = "/lrclib";
  await check();
  assert.deepEqual(await found(), {});
  broken = null;
  await check();
  assert.deepEqual(await found(), {});
});
test("says so when someone else cancelled a download first", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT; cancelAnswer = 404;
  await queued("Bad", "A", { blockDownloads: true });
  assert.equal((await state()).log[0].result, "gone");
  assert.match(JSON.stringify(await page()), /Someone cancelled it first/);
});
test("the 15 minute run saves what it looked up", async () => {
  await check();
  labels.New = true; lyrics.New = EXPLICIT;
  jobs = [{ id: "w1", trackName: "New", artistName: "A" }];
  await plugin.scheduled(input());
  assert.equal(JSON.parse(await readFile(path.join(dataFolder, "songs.json"), "utf8"))["a|new"].label.value, true);
});
test("says when other copies go too, and never removes one it didn't mention", async () => {
  const file = await song("Hit", "A", { label: true, words: EXPLICIT });
  const clean = path.join(library, "A", "Best Of", "Hit.flac");
  await mkdir(path.dirname(clean), { recursive: true });
  // Tagged as another song, so this copy isn't on the list itself.
  await writeFile(clean, flac({ TITLE: "Hit (radio edit)", ARTIST: "A" }));
  await check();
  const { payload } = (await page()).header.actions.find((action) => action.id === "removeAll");
  tracks[0].copies = [clean];
  assert.match((await plugin.actions.removeAll(input({ recycleFolder: bin }, { payload })).catch((error) => error)).message, /other copies/);
  for (const each of [file, clean]) assert.ok(await exists(each));
  await check();
  const home = await page();
  assert.equal(home.header.actions.find((action) => action.id === "removeAll").label, "Remove all 1 song + 1 copy");
  const artist = await page(home.sections[1].items[0].destination.page);
  assert.match(artist.sections[0].items[0].detail, /Remove also takes 1 other copy/);
  await assert.rejects(plugin.actions.removeAll(input({ recycleFolder: bin }, { payload })), /Nothing was removed/);
  assert.equal((await removeAll()).message, "2 songs moved to the recycle folder");
  for (const each of [file, clean]) assert.equal(await exists(each), false);
});
test("keeps the recycled copy when Aurral deletes a song but doesn't answer", async () => {
  const file = await song("Graphic", "A", { label: true, words: EXPLICIT });
  await check();
  slowAnswer = true;
  assert.equal((await removeAll()).message, "1 song moved to the recycle folder");
  assert.equal(await exists(file), false);
  const own = path.join(bin, ".aurral-explicit-filter");
  const [day] = (await readdir(own)).filter((name) => !name.startsWith("."));
  assert.ok(await exists(path.join(own, day, "A", "Album", "Graphic.flac")));
  assert.deepEqual(await found(), {});
});
test("a long removal stops in time and says how to continue", async (t) => {
  const files = [await song("One", "A", { embedded: EXPLICIT }), await song("Two", "A", { embedded: EXPLICIT })];
  await check();
  const { now } = Date;
  duringDelete = async () => { t.mock.method(Date, "now", () => now() + 26 * 60_000); };
  assert.match((await removeAll()).message, /^1 song moved.*1 song left: time is up. Press the button again/);
  assert.deepEqual([await exists(files[0]), await exists(files[1])], [false, true]);
});
test("the 15 minute run judges a waiting download once, until a list or setting changes", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT;
  jobs = [{ id: "w1", trackName: "Bad", artistName: "A" }];
  await plugin.scheduled(input());
  assert.equal((await state()).last.waiting.explicit, 1);
  asked = [];
  await plugin.scheduled(input());
  assert.deepEqual(asked, ["/api/playlists/jobs"]);
  await plugin.actions.allow(input({}, { payload: { artist: "A", title: "Bad" } }));
  await plugin.scheduled(input());
  assert.equal((await state()).last.waiting.explicit, 0);
  await plugin.actions.forget(input({}, { payload: { artist: "A", title: "Bad" } }));
  await plugin.scheduled(input({ blockDownloads: true }));
  assert.deepEqual(cancelled, ["w1"]);
});
test("removes a finished song it never saw queued, only when the last check didn't have it", async () => {
  const mine = await song("Mine", "A", { label: true, words: EXPLICIT });
  const early = await song("Early", "A", { label: true, words: EXPLICIT });
  const on = { blockDownloads: true, recycleFolder: bin };
  const finish = (title, file) => plugin.events["download.finished"](input(on, { track: { title, artist: "A", path: file } }));
  await finish("Early", early);
  assert.ok(await exists(early), "nothing is known before the first check");
  await check(on);
  const fresh = await song("Fresh", "A", { label: true, words: EXPLICIT });
  await finish("Fresh", fresh);
  await finish("Mine", mine);
  assert.equal(await exists(fresh), false);
  assert.ok(await exists(mine));
});
test("two processes can change what is allowed at once", async () => {
  const { execFile } = await import("node:child_process");
  const code = `import p from ${JSON.stringify(new URL("../index.js", import.meta.url).href)};for(let i=0;i<15;i++)await p.actions.allow({dataFolder:process.argv[1],payload:{artist:process.argv[2]+i}})`;
  await Promise.all(["x", "y"].map((name) => new Promise((done, fail) => execFile(process.execPath, ["--input-type=module", "-e", code, dataFolder, name], (error) => (error ? fail(error) : done())))));
  assert.equal(Object.keys((await state()).allowArtists).length, 30);
});
test("songs not looked up yet are counted, not listed as having no lyrics", async () => {
  for (const title of ["Later", "Later 2", "Later 3"]) await song(title, "A", { label: true, words: EXPLICIT });
  await writeFile(path.join(dataFolder, "songs.json"), JSON.stringify(Object.fromEntries(["later", "later2", "later3"].map((key) => [`a|${key}`, { label: { value: true, at: Date.now() } }]))));
  broken = "/lrclib";
  await check({});
  assert.deepEqual(await found(), {});
  assert.equal((await state()).last.left > 0, true);
  assert.match((await state()).last.problem, /500/);
});
test("one song that never works doesn't keep the check going", async () => {
  await song("Fine", "A", { label: true, words: EXPLICIT });
  await song("Broken", "A", { label: true, words: EXPLICIT });
  refused = "Broken";
  await check({});
  assert.deepEqual(await found(), { Fine: "explicit" });
  assert.deepEqual([(await state()).last.left, (await state()).last.problem], [0, null]);
});
test("waits when LRCLIB asks for a pause, and then finds every song", async () => {
  for (const title of ["One", "Two", "Three"]) await song(title, "A", { label: true, words: EXPLICIT });
  busy = 20;
  await check({});
  assert.deepEqual(await found(), { One: "explicit", Two: "explicit", Three: "explicit" });
  assert.deepEqual([(await state()).last.left, (await state()).last.problem], [0, null]);
});
test("a slowed version uses the song's lyrics, and an instrumental is fine", async () => {
  await song("Bad (Slowed + Reverb)", "A", { label: true });
  await song("Beat", "A", { label: true, words: "" });
  lyrics.Bad = EXPLICIT;
  await check({});
  assert.deepEqual(await found(), { "Bad (Slowed + Reverb)": "explicit" });
});
test("only one check runs at a time, and a lock left behind doesn't block the next", async () => {
  const { utimes } = await import("node:fs/promises");
  const lock = path.join(dataFolder, "check.lock");
  await mkdir(lock);
  assert.match((await check({})).message, /already running/);
  await plugin.scheduled(input());
  assert.equal(await exists(path.join(dataFolder, "state.json")), false);
  await utimes(lock, 0, 0);
  assert.match((await check({})).message, /0 songs checked/);
  assert.equal(await exists(lock), false);
});
test("a service that is down never cancels a download or breaks the plugin", async () => {
  labels.Bad = true; lyrics.Bad = EXPLICIT;
  for (const route of ["/deezer", "/lrclib", "/api/library", "/api/playlists"]) {
    broken = route;
    await queued(`Bad`, `Artist ${route}`, { blockDownloads: true });
  }
  assert.ok(cancelled.length === 0);
});
test("doesn't look songs up twice", async () => {
  await song("Graphic", "A", { label: true, words: EXPLICIT });
  await plugin.actions.check(input());
  asked = [];
  await plugin.actions.check(input());
  assert.deepEqual(asked.filter((route) => /deezer|lrclib/.test(route)), []);
  assert.deepEqual(await found(), { Graphic: "explicit" });
});
test("pages fit Aurral's limits, and only admins see songs", async () => {
  for (let index = 0; index < 60; index += 1) await song(`Song ${index}`, "A", { embedded: EXPLICIT, label: true });
  await song("Silent", "", { label: true });
  await song("Nobody's", "", { embedded: EXPLICIT });
  for (let index = 0; index < 30; index += 1) await plugin.actions.allow(input({}, { payload: { artist: `Artist ${index}`, ...(index % 2 && { title: "Song" }) } }));
  await plugin.actions.check(input());
  const artistKey = (await page()).sections[1].items[0].destination.page;
  for (const key of ["home", artistKey, "unsure", "allowed"]) {
    const { header, sections } = await page(key);
    assert.ok(header.title && sections.length <= 12, key);
    for (const { items = [], fields = [] } of sections) {
      assert.ok(fields.length <= 20 && fields.every((field) => field.label.length <= 60 && /^[a-zA-Z][\w-]{0,39}$/.test(field.key)), key);
      assert.ok(items.length <= 50, key);
      assert.equal(new Set(items.map((item) => item.id ?? item.label)).size, items.length);
      for (const item of items) { assert.ok((item.actions ?? []).length <= 3); assert.equal(item.meta, undefined, "squashes the title"); for (const value of [item.title, item.detail]) assert.notEqual(value, ""); }
    }
  }
  assert.match(JSON.stringify(await page()), /61 songs by 2 artists/);
  for (const key of ["explicit", "artist/nope", "allowed/select/1"]) assert.equal(await page(key), null);
  assert.equal(await page("nope"), null);
  assert.doesNotMatch(JSON.stringify(await page("home", {}, { role: "user" })), /Song \d/);
});
test("the manifest fits Aurral's limits", async () => {
  const { actions, settings } = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  for (const { id, label, confirm } of actions) assert.ok(plugin.actions[id] && label.length <= 40 && (confirm?.message.length ?? 0) <= 300, id);
  for (const { key, help } of settings) assert.ok(help.length <= 300, key);
});
test("empties only its own old folders", async () => {
  const own = path.join(bin, ".aurral-explicit-filter");
  for (const folder of [path.join(own, "2020-01-01"), path.join(own, "mine"), path.join(bin, ".aurral-unplayed-cleanup", "2020-01-01")]) await mkdir(folder, { recursive: true });
  await plugin.actions.check(input({ recycleFolder: bin }));
  assert.deepEqual(await readdir(own), ["mine"]);
  assert.ok(await exists(path.join(bin, ".aurral-unplayed-cleanup", "2020-01-01")));
});
