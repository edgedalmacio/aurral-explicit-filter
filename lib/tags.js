import { open, readdir } from "node:fs/promises";
import path from "node:path";

const MAX_BLOCK = 32 * 1024 * 1024;
const SKIP = new Set(["#recycle", "@recycle", "$recycle.bin", "@eadir"]);
const KEEP = {
  title: "title", artist: "artist", album: "album",
  itunesadvisory: "advisory", explicit: "explicit", lyrics: "lyrics", unsyncedlyrics: "lyrics",
};

/** Yields every song file, skipping the same hidden folders as Aurral, and recycle bins. */
export async function* songFiles(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !SKIP.has(entry.name.toLowerCase())) yield* songFiles(file);
    } else if (entry.isFile() && READERS[path.extname(entry.name).toLowerCase()]) yield file;
  }
}

function put(tags, name, value) {
  const key = KEEP[name.toLowerCase().replace(/[ _]/g, "")];
  if (key && tags[key] === undefined) tags[key] = value.replace(/^\uFEFF|\0+$/g, "");
}

async function read(handle, position, length) {
  if (length > MAX_BLOCK) throw new Error("The tags are too large");
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function flac(handle) {
  const tags = {};
  if ((await read(handle, 0, 4)).toString("latin1") !== "fLaC") return tags;
  for (let at = 4; ; ) {
    const head = await read(handle, at, 4);
    if (head.length < 4) return tags;
    const size = head.readUIntBE(1, 3);
    if ((head[0] & 127) === 4) {
      const data = await read(handle, at + 4, size);
      let place = 4 + data.readUInt32LE(0);
      const total = data.readUInt32LE(place);
      place += 4;
      for (let index = 0; index < total; index += 1) {
        const length = data.readUInt32LE(place);
        const text = data.toString("utf8", place + 4, place + 4 + length);
        const split = text.indexOf("=");
        if (split > 0) put(tags, text.slice(0, split), text.slice(split + 1));
        place += 4 + length;
      }
      return tags;
    }
    if (head[0] & 128) return tags;
    at += 4 + size;
  }
}

function* atoms(data, start, end) {
  for (let at = start; at + 8 <= end; ) {
    let size = data.readUInt32BE(at);
    let head = 8;
    if (size === 1 && at + 16 <= end) { size = Number(data.readBigUInt64BE(at + 8)); head = 16; }
    if (size === 0) size = end - at;
    if (size < head) return;
    yield { type: data.toString("latin1", at + 4, at + 8), start: at + head, end: Math.min(at + size, end) };
    at += size;
  }
}

const M4A = { "\xa9nam": "title", "\xa9ART": "artist", "\xa9alb": "album", "\xa9lyr": "lyrics" };

async function m4a(handle) {
  const tags = {};
  const { size: end } = await handle.stat();
  for (let at = 0; at + 8 <= end; ) {
    const head = await read(handle, at, 16);
    let size = head.readUInt32BE(0);
    if (size === 1) size = Number(head.readBigUInt64BE(8));
    if (size === 0) size = end - at;
    if (size < 8) return tags;
    if (head.toString("latin1", 4, 8) === "moov") {
      const data = await read(handle, at, size);
      const find = (range, type, skip = 0) => range && [...atoms(data, range.start + skip, range.end)].find((atom) => atom.type === type);
      const list = find(find(find(find({ start: 0, end: data.length }, "moov"), "udta"), "meta"), "ilst", 4);
      for (const item of list ? atoms(data, list.start, list.end) : []) {
        let name = M4A[item.type];
        for (const part of atoms(data, item.start, item.end)) {
          if (part.type === "name" && item.type === "----") name = data.toString("utf8", part.start + 4, part.end);
          if (part.type !== "data") continue;
          if (item.type === "rtng") tags.rating = data[part.start + 8];
          else if (name) put(tags, name, data.toString("utf8", part.start + 8, part.end));
        }
      }
      return tags;
    }
    at += size;
  }
  return tags;
}

const syncsafe = (data, at) => (data[at] << 21) | (data[at + 1] << 14) | (data[at + 2] << 7) | data[at + 3];

function id3Text(data) {
  if (!data.length) return "";
  const body = data.subarray(1);
  if (data[0] === 3) return body.toString("utf8");
  if (data[0] !== 1 && data[0] !== 2) return body.toString("latin1");
  const big = data[0] === 2 || (body[0] === 0xfe && body[1] === 0xff);
  const even = Buffer.from(body.subarray(0, body.length & ~1));
  return (big ? even.swap16() : even).toString("utf16le").replace(/\uFEFF/g, "");
}

const MP3 = { TIT2: "title", TPE1: "artist", TALB: "album" };

async function mp3(handle) {
  const tags = {};
  const head = await read(handle, 0, 10);
  if (head.toString("latin1", 0, 3) !== "ID3") return tags;
  const data = await read(handle, 10, syncsafe(head, 6));
  for (let at = 0; at + 10 <= data.length && data[at]; ) {
    const id = data.toString("latin1", at, at + 4);
    const size = head[3] === 4 ? syncsafe(data, at + 4) : data.readUInt32BE(at + 4);
    const body = data.subarray(at + 10, at + 10 + size);
    at += 10 + size;
    if (MP3[id]) put(tags, MP3[id], id3Text(body));
    else if (id === "TXXX") {
      const [name, ...value] = id3Text(body).split("\0");
      put(tags, name, value.join(""));
    } else if (id === "USLT" && body.length > 4) {
      // Encoding, three letters of language, then a description that ends in a zero.
      const text = id3Text(Buffer.concat([body.subarray(0, 1), body.subarray(4)]));
      put(tags, "lyrics", text.slice(text.indexOf("\0") + 1));
    }
  }
  return tags;
}

const READERS = { ".flac": flac, ".m4a": m4a, ".mp3": mp3 };

/** Reads only the tags this plugin needs. `label` is true when the file says it is explicit. */
export async function readTags(file) {
  const handle = await open(file, "r");
  try {
    const { title, artist, album, lyrics, rating, advisory, explicit } = await READERS[path.extname(file).toLowerCase()](handle);
    return {
      title: title || path.parse(file).name.replace(/^\d+ - /, ""),
      artist: artist || "",
      album: album || "",
      label: rating === 1 || rating === 4 || advisory === "1" || /^(?:1|x|true|yes)$/i.test(explicit ?? ""),
      lyrics: lyrics || null,
    };
  } finally {
    await handle.close();
  }
}
