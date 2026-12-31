import {markdownRows} from "./markdown.js";
import {pathKey, pinKey, safePath, walk} from "./store.js";

export function directory(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

// Record source line numbers for Mardo's one-based navigation. Ignore apparent
// links in front matter, comments and fenced examples.
export function indexNote(text) {
  const headings = [], blocks = [], targets = new Map(), parents = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const rows = markdownRows(lines), positions = new Map();
  let prev = "", prevDepth = 0;
  function record(pin, line) {
    const id = pinKey(pin);
    if (!targets.has(id)) {
      targets.set(id,line);
      positions.set(id,[line]);
    } else if (positions.get(id).at(-1) !== line) positions.get(id).push(line);
  }
  function entry(subpath,line) {
    const occurrence = positions.get(pinKey(subpath)).length;
    return occurrence > 1 ? {subpath,line,occurrence} : {subpath,line};
  }
  function heading(title, level, line) {
    title = title.trimEnd().replace(/(?:^|[ \t])#+$/, "").trim();
    if (!title) return;
    const pin = "#" + title;
    // The short name lands on the first occurrence. Prefer a qualified
    // Obsidian subpath when a later sibling section repeats that name.
    const repeated = targets.has(pinKey(pin));
    record(pin, line);
    record(pin.replace(/[*_~`]/g, ""), line);
    parents.length = level - 1;
    parents.push(pin);
    let subpath = pin;
    if (level > 1) {
      const nested = parents.join("");
      if (repeated && nested !== pin) subpath = nested;
      record(nested, line);
      record(nested.replace(/[*_~`]/g, ""), line);
    }
    headings.push(entry(subpath, line));
  }
  for (let i = 0; i < lines.length; i++) {
    const row=rows[i];
    if (!row || row.yaml) { prev=""; continue; }
    let s=row.text;
    if (row.depth !== prevDepth) prev = "";
    prevDepth = row.depth;
    const block = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/.exec(s);
    if (block) {
      const subpath = "#^" + block[1];
      record(subpath, i + 1);
      blocks.push(entry(subpath, i+1));
      s = s.slice(0, block.index);
    }
    const atx = /^ {0,3}(#{1,6})[ \t](.*)$/.exec(s);
    if (atx) {
      heading(atx[2], atx[1].length, i + 1);
      prev = "";
    } else if (prev && /^ {0,3}(?:=+|-+)[ \t]*$/.test(s)) {
      heading(prev, s.trim()[0] === "=" ? 1 : 2, i);
      prev = "";
    } else prev = s.trim();
  }
  return {headings, blocks, targets, positions};
}

export function resolve(index, subpath, occurrence=1) {
  if (typeof subpath !== "string" || !subpath.startsWith("#")) return null;
  if (!Number.isSafeInteger(occurrence) || occurrence < 1) return null;
  return index.positions.get(pinKey(subpath))?.[occurrence-1] || null;
}

export function currentPin(text, line, block = false) {
  return currentTarget(text,line,block)?.subpath ?? null;
}

export function currentTarget(text, line, block = false) {
  const index = indexNote(text);
  const pins = block ? index.blocks : index.headings;
  for (let i = pins.length - 1; i >= 0; i--) {
    if (pins[i].line === line || (!block && pins[i].line < line)) return pins[i];
  }
  return null;
}

// Keep exact names for watcher comparisons. Build the folded index only on
// a miss, once per listing, and never guess between ambiguous names.
function lookup(entries, name) {
  if (entries.has(name)) return entries.get(name);
  if (!entries.folded) {
    const folded = new Map();
    for (const [name,entry] of entries) {
      const key = pathKey(name);
      folded.set(key,folded.has(key) ? null : entry);
    }
    entries.folded = folded;
  }
  return entries.folded.get(pathKey(name));
}

async function listing(project, dir) {
  const entries = await project.list({dir});
  if (!entries) return null;
  const result = new Map();
  result.dir = dir;
  for (const entry of entries) result.set(entry.name,entry);
  return result;
}

export async function readDir(project, dir, cache) {
  if (dir && !safePath(dir)) return null;
  // Cache the pending promise, including a missing result. Concurrent misses
  // under the same parent should share one listing for this operation only.
  function list(path) {
    if (!cache) return listing(project,path);
    if (!cache.has(path)) cache.set(path,listing(project,path));
    return cache.get(path);
  }
  const direct = await list(dir);
  if (direct || !dir) return direct;
  // Some project providers require the exact spelling of every ancestor.
  let entries = await list("");
  for (const part of dir.split("/")) {
    const entry = entries && lookup(entries,part);
    if (!entry || !entry.dir) return null;
    const path = entries.dir ? entries.dir + "/" + entry.name : entry.name;
    if (!safePath(path)) return null;
    entries = await list(path);
  }
  return entries;
}

export function listedPath(entries, path, folder = false) {
  if (!entries) return null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const entry = lookup(entries,name);
  if (!entry || !!entry.dir !== folder) return false;
  return entries.dir ? entries.dir + "/" + entry.name : entry.name;
}

export async function exists(project, path, folder = false) {
  if (!safePath(path)) return false;
  const entries = await readDir(project, directory(path));
  return entries && !!listedPath(entries,path,folder);
}

export async function pool(jobs, work) {
  let next = 0;
  async function run() {
    while (next < jobs.length) await work(jobs[next++]);
  }
  await Promise.all(Array.from({length: Math.min(8, jobs.length)}, run));
}

export async function audit(project, doc, readLive = () => null) {
  const issues = [], pins = new Map(), dirs = new Map(), lines = new Map();
  let checked = 0;
  function issue(row, reason) {
    issues.push({key: row.key, path: typeof row.item.path === "string" ? row.item.path : "", reason});
  }
  for (const row of walk(doc)) {
    const {type, path} = row.item;
    if (type !== "file" && type !== "folder") continue;
    checked++;
    if (!safePath(path)) { issue(row, "Unsafe path"); continue; }
    const dir = directory(path);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(row);
  }
  const cache = new Map();
  await pool([...dirs], async ([dir, rows]) => {
    let entries;
    try { entries = await readDir(project, dir, cache); }
    catch (_) { for (const row of rows) issue(row, "Directory unavailable"); return; }
    for (const row of rows) {
      const {type, path, subpath} = row.item;
      const actual = listedPath(entries,path,type === "folder");
      if (!actual) {
        issue(row, type === "file" ? "Missing file" : "Missing folder");
      } else if (type === "file" && subpath) {
        if (!pins.has(actual)) pins.set(actual, []);
        pins.get(actual).push(row);
      }
    }
  });
  cache.clear();
  await pool([...pins], async ([path, rows]) => {
    let index;
    try {
      const live = readLive(path);
      const text = live == null ? await project.read({path, range: "all"}) : live;
      if (typeof text === "string") index = indexNote(text);
    } catch (_) { /* A binary or oversized target is unverified, not missing. */ }
    for (const row of rows) {
      const pin = row.item.subpath;
      if (!index) issue(row, "Could not read pin target");
      else {
        const line = resolve(index, pin,row.item.mardoOccurrence);
        if (line) lines.set(row.key, line);
        else issue(row, typeof pin === "string" && pin.startsWith("#^") ? "Missing block" : "Missing heading");
      }
    }
  });
  return {checked, issues, lines};
}
