import { plural } from "./common.js";

const STRONG = /\b(?:mother ?)?fuck\w*|\bmothafuck\w*|\bcunts?\b|\bf\*+\w*/gi;
const SLURS = /\bnigg\w+|\bfag(?:got)?s?\b|\bretard(?:s|ed)?\b|\btrann(?:y|ies)\b|\bdykes?\b|\bkikes?\b|\bchinks?\b|\bn\*+\w*/gi;
const SEX = /\bpuss(?:y|ies)\b|\bdicks?\b|\bcocks?\b|\bcum(?:ming|s)?\b|\bblow ?jobs?\b|\borgasms?\b|\bclit\b|\btits?\b|\btitties\b|\bhorny\b|\bhoes?\b|\bwhores?\b|\bsluts?\b|\bnaked\b|\bboobs?\b|\bdeepthroat\w*|\bcreampie\w*|\bpenis\b|\bvaginas?\b|\bthrust\w*|\bsex\b|\bstrippers?\b|\brap(?:e|ed|es|ing|ist)\b|\bmoan\w*|\bsuck (?:my|his|it|on)\b|\bride (?:it|me|this|that)\b|\bgo down on\b|\bporn\w*/gi;
const DRUGS = /\bcocaine\b|\bheroin\b|\bxan(?:ax|s|ny|nies)?\b|\bmolly\b|\bperc(?:s|ocets?)?\b|\bweed\b|\bblunts?\b|\bmeth\b|\bmdma\b|\becstasy\b|\bketamine\b|\blsd\b|\bcodeine\b|\boverdos\w*|\bget high\b|\bpills?\b|\bcrack\b|\bjoints?\b|\bstoned\b/gi;

const count = (text, pattern) => text.match(pattern)?.length ?? 0;

export const countWords = (lyrics) => ({
  strong: count(lyrics, STRONG),
  slurs: count(lyrics, SLURS),
  themes: count(lyrics, SEX) + count(lyrics, DRUGS),
});

/** What was found in a song, for one on your block list. */
export function describe({ label, words }) {
  if (!words) return label ? "labelled explicit, no lyrics found" : "no lyrics found";
  const parts = [
    [words.strong, "strong swear word"],
    [words.slurs, "slur"],
    [words.themes, "sexual or drug word"],
  ].filter(([found]) => found).map(([found, name]) => plural(found, name));
  return parts.join(", ") || (label ? "labelled explicit, no explicit words found" : "no explicit words found");
}

/**
 * "explicit", "unsure" (has a label, but no lyrics to judge it by), or "fine".
 * `label` is null when nobody could say.
 */
export function judge({ label, words }, limits) {
  if (!words) return label ? { verdict: "unsure", reason: "Labelled explicit, no lyrics found" } : { verdict: "fine" };
  const reasons = [];
  if (words.strong >= limits.strong) reasons.push(`${words.strong} strong swear words`);
  if (words.slurs >= limits.slurs) reasons.push(`${words.slurs} slurs`);
  if (label && words.themes >= limits.themes) reasons.push(`${words.themes} sexual or drug words`);
  return reasons.length ? { verdict: "explicit", reason: reasons.join(", ") } : { verdict: "fine" };
}
