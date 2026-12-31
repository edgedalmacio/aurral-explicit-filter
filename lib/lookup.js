import { baseTitle, baseUrl, mainArtist, norm, sleep } from "./common.js";

// Deezer allows 50 requests in 5 seconds for one address. Aurral uses Deezer too, so this takes half.
const DEEZER_GAP = Number(process.env.EXPLICIT_FILTER_GAP ?? 200);
let nextTurn = 0;

async function turn() {
  const now = Date.now();
  const at = Math.max(now, nextTurn);
  nextTurn = at + DEEZER_GAP;
  await sleep(at - now);
}

export const aurral = (api, route, options = {}) =>
  fetch(`${baseUrl(api.url)}${route}`, {
    ...options,
    headers: { "X-Api-Key": api.key, ...(options.body && { "Content-Type": "application/json" }) },
    signal: options.signal ?? AbortSignal.timeout(30_000),
  });

/** True when Deezer labels any version of the song explicit, null when it doesn't have the song. */
export async function deezerLabel(title, artist, origin = process.env.EXPLICIT_FILTER_DEEZER ?? "https://api.deezer.com") {
  const clean = (text) => text.replaceAll('"', "");
  const query = new URLSearchParams({ q: `artist:"${clean(mainArtist(artist))}" track:"${clean(baseTitle(title))}"`, limit: 10 });
  await turn();
  const response = await fetch(`${origin}/search?${query}`, { signal: AbortSignal.timeout(15_000) }).catch((error) => {
    throw new Error(`Couldn't reach Deezer (${error.cause?.code ?? error.name})`);
  });
  if (!response.ok) throw new Error(`Deezer answered ${response.status}`);
  const answer = await response.json();
  if (!Array.isArray(answer.data)) throw new Error(`Deezer refused the request (${answer.error?.message ?? "no songs"})`);
  const wanted = norm(baseTitle(title));
  const name = norm(mainArtist(artist));
  const same = answer.data.filter((song) => {
    const found = norm(song.artist?.name);
    return norm(baseTitle(song.title)) === wanted && (found.includes(name) || name.includes(found));
  });
  return same.length ? same.some((song) => song.explicit_lyrics === true) : null;
}

export async function findLyrics(api, title, artist, album) {
  const query = new URLSearchParams({ artist: mainArtist(artist), title: baseTitle(title), ...(album && { album }) });
  const response = await aurral(api, `/lyrics?${query}`);
  if (!response.ok) throw new Error(`Aurral answered ${response.status} for lyrics`);
  const { lyrics } = await response.json();
  return lyrics?.lines?.length ? lyrics.lines.map((line) => line.value).join("\n") : null;
}
