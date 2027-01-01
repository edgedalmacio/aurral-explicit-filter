import { createHash } from "node:crypto";
import { artistKey, gb, mainArtist, plural } from "./common.js";

const PER_SECTION = 50;
const PER_PAGE = 400;
const PREVIEW = 25;

const clip = (text, length = 100) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const link = (page, title, detail) => ({ id: page, title, ...(detail && { detail }), destination: { type: "page", page } });
const byName = (a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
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

const GROUPS = {
  explicit: { title: "Explicit songs", note: "in your Library" },
  unsure: { title: "Listen to these yourself", note: "labelled explicit, but no lyrics found" },
};

/** Your lists can change after a check, so they are applied again here. */
export function groupSongs(state, listed) {
  const groups = { explicit: [], unsure: [] };
  for (const song of state.found) {
    const own = listed(state, song.title, song.artist);
    // Taken off the block list since the last check, which hasn't judged it by its lyrics yet.
    if (own?.verdict === "fine" || (!own && song.blocked)) continue;
    groups[own ? "explicit" : song.verdict].push(own ? { ...song, reason: song.why ? `${own.reason}: ${song.why}` : own.reason } : song);
  }
  for (const songs of Object.values(groups)) songs.sort(byName);
  return groups;
}

const row = (song) => {
  const { id, title, artist, album, reason } = song;
  return {
    id,
    title: clip(title),
    detail: clip([artist, album].filter((text) => text?.trim()).join(", ") || "Unknown artist"),
    meta: clip(reason),
    actions: [
      { id: "remove", label: "Remove", payload: { id } },
      { id: "allow", label: "Always allow", payload: { artist, title } },
    ],
  };
};

/** The count stops an old page from removing songs it didn't show. */
const removeAll = (songs) => ({ id: "removeAll", label: `Remove all ${plural(songs.length, "song")}`, payload: { count: songs.length } });

function rows(items, first) {
  const sections = [];
  for (let start = 0; start < items.length; start += PER_SECTION)
    sections.push({ type: "links", ...(start === 0 && first), items: items.slice(start, start + PER_SECTION) });
  return sections;
}

const RESULTS = {
  blocked: "Cancelled",
  removed: "Removed after downloading",
  report: "Would be cancelled",
  unsure: "Not cancelled, listen to it yourself",
  owned: "Not cancelled, you already have it",
  late: "Finished before it could be cancelled",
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
  if (groups.explicit.length) sections.push({ type: "links", items: [link("artists", "Explicit songs by artist", "Remove or allow one artist's songs at a time"), link("select/explicit/1", "Select several songs", "Tick the ones to remove")] });
  for (const [id, { title, note }] of Object.entries(GROUPS)) {
    const songs = groups[id];
    if (!songs.length) continue;
    sections.push({
      type: "links",
      title,
      detail: `${plural(songs.length, "song")} ${note}, ${gb(totalSize(songs))}`,
      ...(songs.length > PREVIEW && { more: { label: "See all", destination: { type: "page", page: id } } }),
      items: songs.slice(0, PREVIEW).map(row),
    });
  }
  if (state.log.length)
    sections.push({
      type: "links",
      title: "Recent downloads",
      items: state.log.slice(0, PREVIEW).map(({ at, title, artist, result, reason }, index) => ({
        id: `log-${index}`,
        title: clip(title),
        detail: clip(`${artist}, ${ago(at, now)}`),
        meta: clip(`${RESULTS[result]}: ${reason}`),
        actions: [
          { id: "allow", label: "Always allow", payload: { artist, title } },
          { id: "block", label: "Block", payload: { artist, title } },
        ],
      })),
    });
  sections.push({
    type: "form",
    title: "Block an artist or song",
    actionId: "block",
    fields: [
      { key: "artist", label: "Artist", type: "text", required: true },
      { key: "title", label: "Song", type: "text", help: "Leave empty to block everything by this artist." },
    ],
    submitLabel: "Block",
  });
  sections.push({ type: "links", title: "View", items: [link("lists", "Your lists", "What you always allow or block")] });
  const running = progress(state, now);
  const actions = [{ id: "check", label: "Check now" }];
  if (groups.explicit.length && !running) actions.push(removeAll(groups.explicit));
  actions.push({ id: "refresh", label: "Refresh" });
  return { header: { title: "Explicit Filter", ...(running && { detail: running }), actions }, sections };
}

function groupPage(id, pageNumber, songs, running) {
  const pages = Math.max(1, Math.ceil(songs.length / PER_PAGE));
  if (pageNumber > pages) return null;
  const start = (pageNumber - 1) * PER_PAGE;
  const { title, note } = GROUPS[id];
  const more = [link("home", "Explicit Filter")];
  if (pageNumber > 1) more.push(link(`${id}/${pageNumber - 1}`, "Previous page"));
  if (pageNumber < pages) more.push(link(`${id}/${pageNumber + 1}`, "Next page"));
  return {
    header: {
      title,
      detail: `${running ? `${running}. ` : ""}${plural(songs.length, "song")} ${note}, ${gb(totalSize(songs))}${pages > 1 ? `, page ${pageNumber} of ${pages}` : ""}`,
      ...(id === "explicit" && songs.length && { actions: [...(running ? [] : [removeAll(songs)]), { id: "refresh", label: "Refresh" }] }),
    },
    sections: [...rows(songs.slice(start, start + PER_PAGE).map(row)), { type: "links", items: more }],
  };
}

// Aurral has no multi-select list, but a form can have this many tick boxes.
const PER_FORM = 20;
const FORMS = 5;

const entryKey = (list, key) => `e${createHash("sha1").update(`${list}|${key}`).digest("hex").slice(0, 16)}`;
export const songField = (song) => `s${song.id}`;

/** Everything on your block or allow list, with the name its tick box has. */
export function listEntries(state, list) {
  const artists = Object.entries(state[`${list}Artists`]).map(([key, artist]) => ({ from: `${list}Artists`, key, artist, label: `Everything by ${artist}` }));
  const songs = Object.entries(state[list]).map(([key, { artist, title }]) => ({ from: list, key, artist, label: `${artist}: ${title}` }));
  return [...artists, ...songs].sort((a, b) => a.label.localeCompare(b.label)).map((entry) => ({ ...entry, field: entryKey(entry.from, entry.key) }));
}

const SELECT = {
  explicit: { title: "Select explicit songs", actionId: "removeSelected", submitLabel: "Remove selected", back: ["explicit/1", "Explicit songs"] },
  block: { title: "Select from your block list", actionId: "forgetSelected", submitLabel: "Take selected off list", back: ["lists", "Your lists"] },
  allow: { title: "Select from your allow list", actionId: "forgetSelected", submitLabel: "Take selected off list", back: ["lists", "Your lists"] },
};

function selectPage(list, pageNumber, state, songs, running) {
  const { title, actionId, submitLabel, back } = SELECT[list];
  const entries = list === "explicit" ? songs.map((song) => ({ field: songField(song), label: `${song.artist || "Unknown artist"}: ${song.title}`, help: song.reason })) : listEntries(state, list);
  const size = PER_FORM * FORMS;
  const pages = Math.max(1, Math.ceil(entries.length / size));
  if (pageNumber > pages) return null;
  const sections = [];
  for (let start = (pageNumber - 1) * size; start < Math.min(entries.length, pageNumber * size); start += PER_FORM) {
    const part = entries.slice(start, start + PER_FORM);
    sections.push({
      type: "form",
      title: `${start + 1} to ${start + part.length}`,
      actionId,
      submitLabel,
      fields: part.map(({ field, label, help }) => ({ key: field, label: clip(label, 60), type: "boolean", ...(help && { help: clip(help) }) })),
    });
  }
  if (!entries.length) sections.push({ type: "text", body: "This list is empty." });
  const links = [link(...back)];
  if (pageNumber > 1) links.push(link(`select/${list}/${pageNumber - 1}`, "Previous page"));
  if (pageNumber < pages) links.push(link(`select/${list}/${pageNumber + 1}`, "Next page"));
  sections.push({ type: "links", items: links });
  return {
    header: {
      title,
      detail: `${running ? `${running}. ` : ""}${plural(entries.length, "entry").replace("entrys", "entries")}${pages > 1 ? `, page ${pageNumber} of ${pages}` : ""}. Each button covers the group above it`,
      actions: [{ id: "refresh", label: "Refresh" }],
    },
    sections,
  };
}

function artistsPage(songs, running) {
  const artists = new Map();
  for (const song of songs) {
    const key = artistKey(song.artist);
    artists.set(key, [...(artists.get(key) ?? []), song]);
  }
  const entries = [...artists].sort(([, a], [, b]) => b.length - a.length || byName(a[0], b[0]));
  const items = entries.slice(0, PER_PAGE).map(([key, own]) => {
    const artist = mainArtist(own[0].artist);
    return {
      id: key || "unknown",
      title: clip(artist || "Unknown artist"),
      detail: `${plural(own.length, "explicit song")}, ${gb(totalSize(own))}`,
      meta: clip(own.map((song) => song.title).join(", ")),
      ...(artist && { actions: [
        { id: "removeArtist", label: `Remove ${plural(own.length, "song")}`, payload: { artist, count: own.length } },
        { id: "allow", label: "Always allow artist", payload: { artist } },
      ] }),
    };
  });
  const shown = entries.length > PER_PAGE ? `, showing the first ${PER_PAGE}` : "";
  return {
    header: {
      title: "Explicit songs by artist",
      detail: `${running ? `${running}. ` : ""}${plural(songs.length, "song")} by ${plural(entries.length, "artist")}${shown}`,
      actions: [{ id: "refresh", label: "Refresh" }],
    },
    sections: [...rows(items), { type: "links", items: [link("home", "Explicit Filter")] }],
  };
}

function listsPage(state) {
  const artists = (list) => Object.values(list).sort((a, b) => a.localeCompare(b)).map((artist) => ({ title: artist, payload: { artist } }));
  const songs = (list) => Object.values(list).sort(byName).map(({ artist, title }) => ({ title, detail: artist, payload: { artist, title } }));
  const groups = [
    ["Blocked artists", artists(state.blockArtists), 50],
    ["Blocked songs", songs(state.block), 250],
    ["Allowed artists", artists(state.allowArtists), 50],
    ["Allowed songs", songs(state.allow), 100],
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
  if (!sections.length) sections.push({ type: "text", body: "Your lists are empty." });
  const more = [link("home", "Explicit Filter")];
  for (const list of ["block", "allow"]) if (listEntries(state, list).length) more.push(link(`select/${list}/1`, `Select several on your ${list} list`));
  // First, so nobody has to scroll past a long list to find them.
  sections.unshift({ type: "links", items: more });
  const clear = (list, label, count) => (count ? [{ id: "clear", label: `${label} (${count})`, payload: { list } }] : []);
  const size = (...lists) => lists.reduce((sum, list) => sum + Object.keys(list).length, 0);
  const actions = [
    ...clear("block", "Clear block list", size(state.block, state.blockArtists)),
    ...clear("allow", "Clear allow list", size(state.allow, state.allowArtists)),
  ];
  return { header: { title: "Your lists", ...(actions.length && { actions }) }, sections };
}

export function buildPage(key, state, settings, listed, now = Date.now()) {
  if (key === "lists") return listsPage(state);
  const groups = groupSongs(state, listed);
  if (key === "home") return home(state, settings, groups, now);
  if (key === "artists") return artistsPage(groups.explicit, progress(state, now));
  const select = key.match(/^select\/(explicit|block|allow)\/([1-9]\d*)$/);
  if (select) return selectPage(select[1], Number(select[2]), state, groups.explicit, progress(state, now));
  const [id, pageText = "1"] = key.split("/");
  const pageNumber = Number(pageText);
  if (!Object.hasOwn(GROUPS, id) || !Number.isInteger(pageNumber) || pageNumber < 1) return null;
  return groupPage(id, pageNumber, groups[id], progress(state, now));
}
