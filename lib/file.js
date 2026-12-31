import {OBSIDIAN, parse, pathKey, safePath, serialize, walk} from "./store.js";
import {directory, listedPath, pool, readDir} from "./audit.js";

async function read(project, path) {
  if (!safePath(path)) throw Error("Invalid vault path.");
  const raw = await project.read({path, range: "all"});
  if (raw !== null) return {raw,path};
  // Never fall back to overwriting a file that was unreadable or too large.
  const dir = await readDir(project, directory(path));
  const actual = listedPath(dir,path);
  if (actual && actual !== path) {
    const value = await project.read({path:actual,range:"all"});
    if (value !== null) return {raw:value,path:actual};
  }
  if (actual || listedPath(dir,path,true)) throw Error("Bookmarks file is unreadable.");
  return {raw:null,path};
}

export async function load(project, path, seed) {
  const {raw} = await read(project, path);
  let source = null;
  if (raw === null && seed && pathKey(path) !== OBSIDIAN) source = (await read(project, OBSIDIAN)).raw;
  const text = raw === null ? source : raw;
  return {raw, source, doc: text === null ? {items: []} : parse(text)};
}

function withinLimit(text) {
  if (text.length > 1048576) return false;
  let bytes = 0;
  for (const ch of text) {
    const n = ch.codePointAt(0);
    bytes += n <= 127 ? 1 : n <= 2047 ? 2 : n <= 65535 ? 3 : 4;
  }
  return bytes <= 1048576;
}

export async function save(project, path, base, next, writable) {
  const original = base.raw || base.source || "";
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  let text = bom + serialize(next);
  if (original.includes("\r\n")) text = text.replace(/\n/g,"\r\n");
  // Indentation alone can push a deeply nested, otherwise editable tree over the cap.
  if (!withinLimit(text)) {
    text = bom + JSON.stringify(next);
    if (!withinLimit(text)) throw Error("Bookmarks exceed the 1 MiB project read limit.");
  }
  const current = await read(project,path);
  if (current.raw !== base.raw ||
      (base.source !== null && (await read(project, OBSIDIAN)).raw !== base.source))
    throw Error("Bookmarks changed on disk. Reload before editing.");
  path = current.path;
  if (base.raw === null) {
    let dir = "";
    for (const part of path.split("/").slice(0, -1)) {
      dir = (dir ? dir + "/" : "") + part;
      if (!await readDir(project, dir)) {
        if (!writable()) throw Error("Check the active vault before creating a directory.");
        if (!await project.createDirectory({dir})) throw Error("Could not create the bookmarks directory.");
      }
    }
  }
  if (!writable()) throw Error("Close the bookmarks file and check the active vault before saving.");
  if (text === base.raw) return base;
  const mode = base.raw === null ? "create" : "overwrite";
  if (!await project.write({path, text, mode})) throw Error("Save refused. No changes applied.");
  return {raw: text, source: null, doc: next};
}

function stamp(entry) {
  if (!entry || !entry.created || entry.modified == null || (!entry.dir && !entry.size)) return "";
  return JSON.stringify([!!entry.dir, entry.created, entry.modified, entry.size]);
}

// File events are only hints. Track metadata for bookmarked parents, never
// bodies. A disappearing path alone is insufficient evidence for a rename.
export async function watchParents(project, doc, previous = new Map()) {
  const dirs = new Map(), pending = [], cache = new Map();
  for (const {item} of walk(doc)) {
    if ((item.type !== "file" && item.type !== "folder") || !safePath(item.path)) continue;
    const dir = directory(item.path);
    const key = pathKey(dir);
    if (dirs.has(key)) continue;
    dirs.set(key,previous.get(key) || null);
    if (!previous.has(key)) pending.push([key,dir]);
  }
  await pool(pending,async ([key,dir]) => {
    try { dirs.set(key,await readDir(project,dir,cache)); }
    catch (_) { /* Keep the parent unverified. */ }
  });
  return dirs;
}

export async function findRenames(project, previous, paths) {
  const dirty = new Map(), reported = new Set(paths.map(p => pathKey(p.replace(/\/$/, ""))));
  const subtrees = new Set();
  for (const path of paths) {
    if (path === "./" || path.endsWith("/")) {
      subtrees.add(pathKey(path));
      // The entry that identifies a renamed directory lives in its parent.
      const folder = path.slice(0, -1);
      if (safePath(folder)) dirty.set(pathKey(directory(folder)), directory(folder));
    } else if (safePath(path)) {
      const dir = directory(path);
      dirty.set(pathKey(dir),dir);
    }
  }
  if (subtrees.size) for (const [key,entries] of previous) {
    let affected = subtrees.has("./");
    for (let at=0; !affected && at<key.length; ) {
      const slash=key.indexOf("/",at);
      const end=slash<0 ? key.length : slash;
      affected=subtrees.has(key.slice(0,end)+"/");
      at=end+1;
    }
    if (affected) dirty.set(key,entries ? entries.dir : key);
  }
  const old = new Map(), fresh = new Map();
  function index(map, entries) {
    if (!entries) return;
    const dir = entries.dir;
    for (const [name, entry] of entries) {
      const id = stamp(entry);
      if (!id) continue;
      const path = dir ? dir + "/" + name : name;
      map.set(id, map.has(id) ? null : {path, folder:entry.dir});
    }
  }
  const next = new Map(previous), cache = new Map();
  await pool([...dirty],async ([key,dir]) => {
    const before = previous.get(key);
    let after;
    try { after = await readDir(project, dir, cache); } catch (_) { return; }
    if (previous.has(key) || after) next.set(key, after);
    index(old, before);
    index(fresh, after);
  });
  const pairs = [], folders = [];
  for (const [id, prior] of old) {
    const from = prior?.path, to = fresh.get(id)?.path;
    if (!safePath(from) || !safePath(to) || from === to) continue;
    // A folder repair affects an entire subtree. Require both names in
    // addition to a unique metadata match, never just a bulk refresh.
    if (prior.folder && (!reported.has(pathKey(from)) || !reported.has(pathKey(to)))) continue;
    const after = next.get(pathKey(directory(from))), before = previous.get(pathKey(directory(to)));
    if (after && !after.has(from.split("/").pop()) &&
        (before ? !before.has(to.split("/").pop()) : reported.has(pathKey(to)))) {
      (prior.folder ? folders : pairs).push([from, to]);
    }
  }
  return {pairs, folders, next};
}
