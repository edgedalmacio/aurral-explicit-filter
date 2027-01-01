import { createHash } from "node:crypto";

export const DAY = 86_400_000;

export const norm = (value) => {
  const text = String(value ?? "").normalize("NFKC").toLowerCase();
  return text.replace(/[^\p{L}\p{N}]+/gu, "") || text.trim();
};
/** "Song (feat. Someone) [Explicit]" and "Song" are one song. A remix or live version is another. */
export const baseTitle = (title) =>
  String(title ?? "").replace(/\s*[([](?:feat|ft|with|explicit|clean|remaster|album version)\b[^)\]]*[)\]]/giu, "").trim() || String(title ?? "");
export const mainArtist = (artist) =>
  String(artist ?? "").split(/;|\0|\s+(?:feat|ft)\.?\s+|\s+featuring\s+/iu)[0].trim();
export const artistKey = (artist) => norm(mainArtist(artist));
export const songKey = (title, artist) => `${artistKey(artist)}|${norm(baseTitle(title))}`;
/** Aurral lists a song with guests as "Artist, Guest, Guest", where its file and downloads can say "Artist". */
export function sameArtist(one, other) {
  const [a, b] = [one, other].map((artist) => mainArtist(artist).normalize("NFKC").toLowerCase());
  return artistKey(one) === artistKey(other) || (a && b && (a.startsWith(`${b},`) || b.startsWith(`${a},`)));
}
/** What you always allow wins over labels and lyrics. */
export const isAllowed = (state, title, artist) => Boolean(state.allow[songKey(title, artist)] || state.allowArtists[artistKey(artist)]);
/** Every file that goes when these songs are removed, because Aurral removes all copies of a song at once. */
export const filesRemoved = (songs) => new Set(songs.flatMap((song) => [song.path, ...(song.copies ?? [])]));
export const shortId = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);
export const baseUrl = (url) => String(url).trim().replace(/\/+$/, "");
export const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
export const plural = (count, word) => `${count.toLocaleString("en")} ${word}${count === 1 ? "" : "s"}`;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function number(value, label, fallback, min) {
  const result = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isFinite(result) || result < min) throw new Error(`${label} must be at least ${min}`);
  return result;
}
