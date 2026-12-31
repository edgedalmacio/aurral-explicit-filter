import { baseTitle, baseUrl, mainArtist, norm, sleep } from "./common.js";

// Deezer allows 50 requests in 5 seconds for one address. Aurral uses Deezer too, so this takes half.
export const DEEZER_GAP = Number(process.env.EXPLICIT_FILTER_GAP ?? 200);
// LRCLIB is run by volunteers and slows down anyone who asks more than a few times a second.
const LYRICS_GAP = DEEZER_GAP * 2;
const BUSY_PAUSE = DEEZER_GAP * 150;
const next = { deezer: 0, lyrics: 0 };

async function turn(service, gap) {
  // Asked again after waiting, because the service can have asked for a pause meanwhile.
  for (let wait = next[service] - Date.now(); wait > 0; wait = next[service] - Date.now()) await sleep(wait);
  next[service] = Date.now() + gap;
}

/** The service works, but wants a pause. The song is asked again later. */
export class BusyError extends Error {}

function pause(service, name, seconds) {
  // Never longer than the usual pause, so a check still ends within Aurral's time limit.
  const wait = seconds > 0 ? Math.min(seconds * 1000, BUSY_PAUSE) : BUSY_PAUSE;
  next[service] = Math.max(next[service], Date.now() + wait);
  throw new BusyError(`${name} asked for a pause`);
}

export const aurral = (api, route, options = {}) =>
  fetch(`${baseUrl(api.url)}${route}`, {
    ...options,
    headers: { "X-Api-Key": api.key, ...(options.body && { "Content-Type": "application/json" }) },
    signal: options.signal ?? AbortSignal.timeout(30_000),
  });

/** True when Deezer labels any version of the song explicit, null when it doesn't have the song. */
export async function deezerLabel(title, artist, origin = process.env.EXPLICIT_FILTER_DEEZER ?? "https://api.deezer.com") {
  // Quotes would end the search text, and Deezer refuses anything that looks like HTML, such as "<3".
  const clean = (text) => text.replace(/["<>]/g, " ").replace(/\s+/g, " ").trim();
  const query = new URLSearchParams({ q: `artist:"${clean(mainArtist(artist))}" track:"${clean(baseTitle(title))}"`, limit: 10 });
  await turn("deezer", DEEZER_GAP);
  const response = await fetch(`${origin}/search?${query}`, { signal: AbortSignal.timeout(15_000) }).catch((error) => {
    throw new Error(`Couldn't reach Deezer (${error.cause?.code ?? error.name})`);
  });
  if (response.status === 429) pause("deezer", "Deezer", Number(response.headers.get("retry-after")));
  if (!response.ok) throw new Error(`Deezer answered ${response.status}`);
  const answer = await response.json();
  if (answer.error?.code === 4) pause("deezer", "Deezer", 5); // Its own code for too many requests.
  if (!Array.isArray(answer.data)) throw new Error(`Deezer refused the request (${answer.error?.message ?? "no songs"})`);
  const wanted = norm(baseTitle(title));
  const name = norm(mainArtist(artist));
  const same = answer.data.filter((song) => {
    const found = norm(song.artist?.name);
    return norm(baseTitle(song.title)) === wanted && (found.includes(name) || name.includes(found));
  });
  return same.length ? same.some((song) => song.explicit_lyrics === true) : null;
}

const withoutBrackets = (title) => title.replace(/\s*[([][^)\]]*[)\]]/gu, "").trim() || title;

/**
 * Asks LRCLIB itself. Aurral's own lyrics answer is the same for "no lyrics" and "LRCLIB didn't answer",
 * and only the first may be remembered.
 */
export async function findLyrics(title, artist, origin = process.env.EXPLICIT_FILTER_LRCLIB ?? "https://lrclib.net") {
  const wanted = baseTitle(title);
  const name = norm(mainArtist(artist));
  const ask = async (text) => {
    await turn("lyrics", LYRICS_GAP);
    const response = await fetch(`${origin}/api/search?${new URLSearchParams({ track_name: text, artist_name: mainArtist(artist) })}`, {
      headers: { "User-Agent": "aurral-explicit-filter" },
      signal: AbortSignal.timeout(20_000),
    }).catch((error) => {
      throw new Error(`Couldn't reach LRCLIB (${error.cause?.code ?? error.name})`);
    });
    if (response.status === 429) pause("lyrics", "LRCLIB", Number(response.headers.get("retry-after")));
    if (!response.ok) throw new Error(`LRCLIB answered ${response.status}`);
    const songs = await response.json();
    if (!Array.isArray(songs)) throw new Error("LRCLIB sent an answer this plugin can't read");
    const same = songs.filter((song) => {
      const found = norm(song.artistName);
      return norm(baseTitle(song.trackName)) === norm(text) && (found.includes(name) || name.includes(found));
    });
    const match = same.find((song) => song.plainLyrics || song.syncedLyrics);
    if (match) return match.plainLyrics || match.syncedLyrics;
    // No words is an answer too.
    return same.some((song) => song.instrumental) ? "" : null;
  };
  const lyrics = await ask(wanted);
  // A slowed or live version nearly always has the words of the song itself.
  const plain = withoutBrackets(wanted);
  return lyrics ?? (norm(plain) === norm(wanted) ? null : ask(plain));
}
