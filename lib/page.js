import { artistKey, filesRemoved, gb, isAllowed, mainArtist, plural, shortId } from "./common.js";

const PER_SECTION = 50;
const PER_PAGE = 400;
const MAX_ARTISTS = 300; // Aurral allows 12 sections of 50 rows on a page
const PREVIEW = 25;

const clip = (text, length = 100) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const link = (page, title, detail) => ({ id: page, title, ...(detail && { detail }), destination: { type: "page", page } });
const byName = (a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
const artistPageId = (artist) => shortId(artistKey(artist));
const totalSize = (songs) => songs.reduce((sum, song) => sum + song.size, 0);

function ago(at, now) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  if (minutes < 1440) return `${plural(Math.floor(minutes / 60), "hour")} ago`;
  return `${plural(Math.floor(minutes / 1440), "day")} ago`;
}

const STALLED = 5 * 60_000; // Aurral was restarted halfway

export function progress({ removing }, now) {
  if (!removing || now - removing.at > STALLED) return null;
  return `Removing songs: ${removing.done} of ${removing.total} done (${Math.floor((removing.done / removing.total) * 100)}%)`;
}

/** What you allow can change after a check, so it is applied again here. */
export function groupSongs(state) {
  const groups = { explicit: [], unsure: [] };
  for (const song of state.found) if (!isAllowed(state, song.title, song.artist)) groups[song.verdict].push(song);
  for (const songs of Object.values(groups)) songs.sort(byName);
  return groups;
}

// Aurral has a "meta" text beside the buttons, but it never shrinks and squashes the title, so it isn't used.
const row = (song, parts) => {
  const { id, title, artist } = song;
  return {
    id,
    title: clip(title),
    detail: clip(parts.filter((text) => text?.trim()).join(" · ") || "Unknown artist", 160),
    actions: [
      { id: "remove", label: "Remove", payload: { id } },
      { id: "allow", label: "Always allow", payload: { artist, title } },
    ],
  };
};

/** On an artist's page the artist is known, and for songs without lyrics the reason is. */
const otherCopies = ({ copies }) => (copies?.length ? `Remove also takes ${copies.length === 1 ? "1 other copy" : `${copies.length} other copies`}` : "");
const explicitRow = (song) => row(song, [song.reason, otherCopies(song), song.album]);
const unsureRow = (song) => row(song, [song.artist, otherCopies(song), song.album]);

/** "Remove 3 songs + 1 copy", when a copy that isn't listed goes too. The count stops an old page from removing songs it didn't show. */
function removeMany(id, verb, songs, payload = {}) {
  const count = filesRemoved(songs).size;
  const extra = count - songs.length;
  return { id, label: `${verb} ${plural(songs.length, "song")}${extra ? ` + ${extra} ${extra === 1 ? "copy" : "copies"}` : ""}`, payload: { ...payload, count } };
}

function rows(items, first) {
  const sections = [];
  for (let start = 0; start < items.length; start += PER_SECTION)
    sections.push({ type: "links", ...(start === 0 && first), items: items.slice(start, start + PER_SECTION) });
  return sections;
}

const artistActions = (artist, songs, running) =>
  artist
    ? [
        ...(running ? [] : [removeMany("removeArtist", "Remove", songs, { artist })]),
        { id: "allow", label: "Always allow artist", payload: { artist } },
      ]
    : [];

/** One row for each artist, with the most songs first. */
function artistRows(songs) {
  const artists = Map.groupBy(songs, (song) => artistPageId(song.artist));
  const entries = [...artists].sort(([, a], [, b]) => b.length - a.length || byName(a[0], b[0]));
  const items = entries.slice(0, MAX_ARTISTS).map(([id, own]) => {
    const artist = mainArtist(own[0].artist);
    return {
      ...link(`artist/${id}`, clip(artist || "Unknown artist"), `${plural(own.length, "explicit song")}, ${gb(totalSize(own))}`),
      actions: artistActions(artist, own),
    };
  });
  const shown = entries.length > MAX_ARTISTS ? `, showing the first ${MAX_ARTISTS}` : "";
  return rows(items, { title: "Explicit songs", detail: `${plural(songs.length, "song")} by ${plural(entries.length, "artist")}${shown}, ${gb(totalSize(songs))}. Open an artist to choose songs` });
}

const RESULTS = {
  blocked: "Cancelled",
  removed: "Removed after downloading",
  report: "Would be cancelled",
  unsure: "Not cancelled, listen to it yourself",
  owned: "Not cancelled, you already have it",
  late: "Finished before it could be cancelled",
  gone: "Someone cancelled it first",
  failed: "Couldn't be stopped",
};

function home(state, settings, groups, now) {
  const { last } = state;
  const blocking = settings.blockDownloads === true;
  const items = [
    { label: "New downloads", value: blocking ? "Explicit songs are cancelled" : "Only reported, nothing is cancelled" },
    { label: "Last check", value: state.checkedAt ? `${ago(state.checkedAt, now)}, ${plural(last.files, "song")}` : "Not yet" },
  ];
  if (last) items.push({ label: "Labelled explicit", value: plural(last.labelled, "song") });
  if (last?.waiting?.waiting) items.push({ label: "Waiting to download", value: `${plural(last.waiting.waiting, "song")}, ${last.waiting.explicit} explicit` });
  if (last?.left) items.push({ label: "Not checked yet", value: `${plural(last.left, "song")}, the next check continues` });
  if (last?.failed) items.push({ label: "Couldn't be read", value: plural(last.failed, "file") });
  if (last?.problem) items.push({ label: "Stopped early", value: clip(last.problem, 200) });
  const sections = [{ type: "text", title: "Summary", items }];
  if (groups.explicit.length) sections.push(...artistRows(groups.explicit));
  if (groups.unsure.length)
    sections.push({
      type: "links",
      title: "Listen to these yourself",
      detail: `${plural(groups.unsure.length, "song")} labelled explicit, but no lyrics found`,
      ...(groups.unsure.length > PREVIEW && { more: { label: "See all", destination: { type: "page", page: "unsure" } } }),
      items: groups.unsure.slice(0, PREVIEW).map(unsureRow),
    });
  if (state.log.length)
    sections.push({
      type: "links",
      title: "Recent downloads",
      items: state.log.slice(0, PREVIEW).map(({ at, title, artist, result, reason }, index) => ({
        id: `log-${index}`,
        title: clip(title),
        detail: clip(`${artist}, ${ago(at, now)} · ${RESULTS[result]}: ${reason}`, 200),
        actions: [{ id: "allow", label: "Always allow", payload: { artist, title } }],
      })),
    });
  sections.push({ type: "links", title: "View", items: [link("allowed", "Always allowed", "Songs and artists that are never reported or cancelled")] });
  const running = progress(state, now);
  const actions = [{ id: "check", label: "Check now" }];
  if (groups.explicit.length && !running) actions.push(removeMany("removeAll", "Remove all", groups.explicit));
  actions.push({ id: "refresh", label: "Refresh" });
  return { header: { title: "Explicit Filter", ...(running && { detail: running }), actions }, sections };
}

function unsurePage(songs) {
  const shown = songs.length > PER_PAGE ? `, showing the first ${PER_PAGE}` : "";
  return {
    header: { title: "Listen to these yourself", detail: `${plural(songs.length, "song")} labelled explicit, but no lyrics found${shown}` },
    sections: [...rows(songs.slice(0, PER_PAGE).map(unsureRow)), { type: "links", items: [link("home", "Explicit Filter")] }],
  };
}

function artistPage(id, songs, running) {
  const own = songs.filter((song) => artistPageId(song.artist) === id);
  const back = { type: "links", items: [link("home", "Explicit Filter")] };
  if (!own.length) return { header: { title: "No explicit songs left" }, sections: [{ type: "text", body: "This artist has no songs on the list any more." }, back] };
  const artist = mainArtist(own[0].artist);
  const shown = own.length > PER_PAGE ? `, showing the first ${PER_PAGE}` : "";
  return {
    header: {
      title: clip(artist || "Unknown artist"),
      detail: `${running ? `${running}. ` : ""}${plural(own.length, "explicit song")}, ${gb(totalSize(own))}${shown}`,
      actions: [...artistActions(artist, own, running), { id: "refresh", label: "Refresh" }],
    },
    sections: [...rows(own.slice(0, PER_PAGE).map(explicitRow)), back],
  };
}

function allowedPage(state) {
  const artists = (list) => Object.values(list).sort((a, b) => a.localeCompare(b)).map((artist) => ({ title: artist, payload: { artist } }));
  const songs = (list) => Object.values(list).sort(byName).map(({ artist, title }) => ({ title, detail: artist, payload: { artist, title } }));
  const groups = [
    ["Artists", artists(state.allowArtists), 200],
    ["Songs", songs(state.allow), 250],
  ];
  const sections = groups.flatMap(([title, entries, limit]) =>
    rows(
      entries.slice(0, limit).map((entry, index) => ({
        id: `${title}-${index}`,
        title: clip(entry.title),
        ...(entry.detail && { detail: clip(entry.detail) }),
        actions: [{ id: "forget", label: "Take off list", payload: entry.payload }],
      })),
      { title, detail: entries.length > limit ? `Showing ${limit} of ${entries.length}` : `${entries.length}` },
    ),
  );
  if (!sections.length) sections.push({ type: "text", body: "Nothing yet. Press Always allow on a song or artist to add it here." });
  // First, so nobody has to scroll past a long list to find it.
  sections.unshift({ type: "links", items: [link("home", "Explicit Filter")] });
  const count = groups.reduce((sum, [, entries]) => sum + entries.length, 0);
  return { header: { title: "Always allowed", ...(count && { actions: [{ id: "clear", label: `Clear list (${count})` }] }) }, sections };
}

export function buildPage(key, state, settings, now = Date.now()) {
  if (key === "allowed") return allowedPage(state);
  const groups = groupSongs(state);
  if (key === "home") return home(state, settings, groups, now);
  if (key === "unsure") return unsurePage(groups.unsure);
  const [, artist] = key.match(/^artist\/([0-9a-f]{16})$/) ?? [];
  return artist ? artistPage(artist, groups.explicit, progress(state, now)) : null;
}
