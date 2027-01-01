// Runs the plugin in a real, temporary Aurral using only Aurral's public API.
//   node compat/run.mjs [image]     (needs Docker, or CONTAINER_ENGINE=podman)
import http from "node:http";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const IMAGE = process.argv[2] ?? "ghcr.io/lklynet/aurral:latest";
const ENGINE = process.env.CONTAINER_ENGINE ?? "docker";
const PORT = process.env.PORT ?? "3977";
const NAME = `aurral-compat-${process.pid}`;
const AURRAL = `http://127.0.0.1:${PORT}`;
const LOGIN = { username: "tester", password: "Temporary-Pass-4821" };
const ID = "explicit-filter";
const repo = fileURLToPath(new URL("..", import.meta.url));
const engine = (...args) => execFileSync(ENGINE, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const EXPLICIT = Array(8).fill("fuck").join(" ");
const SONGS = [
  { title: "Graphic Song", artist: "Journey", album: "Escape", lyrics: EXPLICIT },
  { title: "Harmless Song", artist: "Halsey", album: "Manic", lyrics: "la la la" },
];
const fileOf = ({ title, artist, album }) => `/music/${artist}/${album}/01 - ${title}.m4a`;

let token;
async function call(method, path, body) {
  const response = await fetch(`${AURRAL}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** The API that phone apps such as Substreamer use. */
async function subsonic(method, extra = {}) {
  const query = new URLSearchParams({ u: LOGIN.username, p: LOGIN.password, v: "1.16.1", c: "compat", f: "json", ...extra });
  const response = await fetch(`${AURRAL}/rest/${method}.view?${query}`, { signal: AbortSignal.timeout(30_000) });
  const body = (await response.json())["subsonic-response"];
  if (body.status !== "ok") throw new Error(`${method}: ${body.error?.message}`);
  return body;
}

async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const filesLeft = () => engine("exec", NAME, "find", "/music", "-type", "f", "-not", "-path", "*/#recycle/*").trim().split("\n").filter(Boolean).sort();
const findSong = async (title) =>
  (await subsonic("search3", { query: title })).searchResult3?.song?.find((song) => song.title === title);

// Stands in for Deezer and LRCLIB, so the answers are always the same and nobody's service is used for tests.
const swearing = Array(6).fill("fuck").join(" ");
const services = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const title = url.searchParams.get("track_name");
  const artistName = url.searchParams.get("artist_name");
  res.end(JSON.stringify(url.pathname === "/search" ? { data: [] } : artistName === "Rude Band" ? [{ trackName: title, artistName, plainLyrics: swearing }] : []));
});
await new Promise((done) => services.listen(Number(PORT) + 1000, "127.0.0.1", done));
const SERVICES = `http://127.0.0.1:${Number(PORT) + 1000}`;

let failed = false;
try {
  // Everything stays inside the container, so nothing on this computer can be deleted.
  engine("create", "--name", NAME, "--network", "host", "-e", `PORT=${PORT}`, "-e", "LIBRARY_FOLDER=/music", IMAGE);
  engine("start", NAME);
  await until("Aurral to start", () => call("GET", "/health/live"));
  console.log("Aurral", (await call("GET", "/health")).appVersion);

  engine("exec", NAME, "mkdir", "-p", `/config/plugins/${ID}`);
  for (const file of ["manifest.json", "index.js", "lib"]) engine("cp", `${repo}/${file}`, `${NAME}:/config/plugins/${ID}/`);
  // Aurral doesn't pass environment variables on to plugins, so the addresses are changed in this copy.
  engine("exec", NAME, "sed", "-i", `s#https://api.deezer.com#${SERVICES}#; s#https://lrclib.net#${SERVICES}#`, `/config/plugins/${ID}/lib/lookup.js`);
  for (const song of SONGS) {
    const file = fileOf(song);
    const folder = file.slice(0, file.lastIndexOf("/"));
    engine("exec", NAME, "mkdir", "-p", folder);
    engine("exec", NAME, "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${300 + SONGS.indexOf(song) * 100}:duration=2`,
      "-c:a", "aac", "-metadata", `title=${song.title}`, "-metadata", `artist=${song.artist}`,
      "-metadata", `album_artist=${song.artist}`, "-metadata", `album=${song.album}`, "-metadata", `lyrics=${song.lyrics}`, file);
    engine("exec", NAME, "touch", `${folder}/album.nfo`, `${folder}/folder.jpg`);
  }
  engine("exec", NAME, "chmod", "-R", "a+rwX", "/music", "/config/plugins");
  engine("restart", NAME); // Aurral finds plugin folders when it starts.
  await until("Aurral to restart", () => call("GET", "/health/live"));

  await call("POST", "/onboarding/complete", { authUser: LOGIN.username, authPassword: LOGIN.password, downloadFolderPath: "/music" });
  token = (await call("POST", "/auth/login", LOGIN)).token;
  await subsonic("startScan", { fullScan: "true" });
  await until("the sample songs", async () => (await Promise.all(SONGS.map(({ title }) => findSong(title)))).every(Boolean));

  await call("PUT", "/playlists/worker/settings", { paused: true }); // Nothing is really downloaded.
  engine("exec", NAME, "mkdir", "-p", "/music/#recycle");
  engine("exec", NAME, "chmod", "777", "/music/#recycle");
  await call("PUT", `/plugins/${ID}`, { enabled: true, settings: { recycleFolder: "/music/#recycle" } });
  const action = (id, body = {}) => call("POST", `/plugins/${ID}/actions/${id}`, { page: "home", ...body });
  const page = async (key = "home") => JSON.stringify(await call("GET", `/plugins/${ID}/page?key=${key}`));
  await until("the plugin to load", page);
  const jobs = async () => (await call("GET", "/playlists/jobs?status=pending")).map((job) => job.trackName);
  const request = (trackName) => call("POST", "/library/downloads/track", { artistName: "Rude Band", trackName });

  await request("First Song");
  await action("check");
  await until("the report", async () => (await page()).includes("Would be cancelled"), 20);
  assert.deepEqual(await jobs(), ["First Song"], "a download was cancelled while blocking is off");
  await until("the first check to end", async () => !(await page()).includes("Not yet"));
  await wait(1000);
  console.log("ok  only reports an explicit download while blocking is off");

  await call("PUT", `/plugins/${ID}`, { settings: { recycleFolder: "/music/#recycle", blockDownloads: true } });
  await request("Second Song");
  await action("check");
  await until("the download to be cancelled", async () => !(await jobs()).includes("Second Song"), 40);
  await until("the result", async () => (await page()).includes("Cancelled: "));
  console.log("ok  cancels an explicit download once blocking is on");

  const before = filesLeft();
  await until("the check", async () => (await page()).includes("Graphic Song"), 90);
  assert.doesNotMatch(await page(), /Harmless|Halsey/);
  assert.deepEqual(await jobs(), [], "the check left a blocked download waiting");
  assert.deepEqual(filesLeft(), before, "a check removed a song");
  console.log("ok  lists the explicit song from its saved lyrics, cancels waiting downloads, and removes nothing");

  const { items } = (await call("GET", `/plugins/${ID}/page?key=home`)).sections.find(({ title }) => title === "Explicit songs");
  assert.equal(items[0].title, "Journey");
  const { sections } = await call("GET", `/plugins/${ID}/page?key=${items[0].destination.page}`);
  assert.equal(sections[0].items[0].title, "Graphic Song");
  await action("remove", { payload: sections[0].items[0].actions[0].payload });
  assert.deepEqual(filesLeft(), before.filter((file) => !file.startsWith("/music/Journey/")));
  const recycled = engine("exec", NAME, "find", "/music/#recycle", "-name", "*.m4a", "-size", "+0").trim();
  assert.match(recycled, /^\/music\/#recycle\/\.aurral-explicit-filter\/[\d-]{10}\/Journey\/Escape\/01 - Graphic Song\.m4a$/);
  await subsonic("startScan", { fullScan: "true" });
  await wait(1000);
  await until("the scan to end", async () => !(await subsonic("getScanStatus")).scanStatus.scanning);
  assert.equal(await findSong(SONGS[0].title), undefined, "Aurral added the recycled song again");
  assert.ok(await findSong(SONGS[1].title), "the scan lost another song");
  console.log("ok  Remove recycles one song, and Aurral doesn't add it again");

  for (const title of ["One", "Two"]) await action("allow", { payload: { artist: "Nice Band", title } });
  const listForm = (await call("GET", `/plugins/${ID}/page?key=allowed/select/1`)).sections[0];
  await action("forgetSelected", { page: "allowed/select/1", values: Object.fromEntries(listForm.fields.map((field) => [field.key, field.label.endsWith("One")])) });
  assert.doesNotMatch(await page("allowed"), /"One"/);
  assert.match(await page("allowed"), /"Two"/);
  await action("clear", { page: "allowed" });
  assert.match(await page("allowed"), /Nothing yet/);
  console.log("ok  takes ticked entries off the allowed list, and clears it");
} catch (error) {
  failed = true;
  console.error(`FAILED with ${IMAGE}:`, error.message);
  try {
    console.error("Page:", JSON.stringify(await call("GET", `/plugins/${ID}/page?key=home`)));
    console.error("Jobs:", JSON.stringify(await call("GET", "/playlists/jobs")).slice(0, 1500));
    console.error("Logs:", JSON.stringify((await call("GET", "/logs?limit=30"))).slice(0, 4000));
  } catch {}
  try {
    console.error(execFileSync("sh", ["-c", `${ENGINE} logs --tail 40 ${NAME} 2>&1`], { encoding: "utf8" }));
  } catch {}
} finally {
  if (!process.env.KEEP) try { engine("rm", "-f", "-v", NAME); } catch {}
}
process.exit(failed ? 1 : 0);
