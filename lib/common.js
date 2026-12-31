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
export const baseUrl = (url) => String(url).trim().replace(/\/+$/, "");
export const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
export const plural = (count, word) => `${count.toLocaleString("en")} ${word}${count === 1 ? "" : "s"}`;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function number(value, label, fallback, min) {
  const result = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isFinite(result) || result < min) throw new Error(`${label} must be at least ${min}`);
  return result;
}
