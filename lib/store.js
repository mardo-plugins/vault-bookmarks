// The parsed Obsidian document is the model. UI keys are transient index paths,
// never IDs written into somebody else's JSON.
export const OBSIDIAN = ".obsidian/bookmarks.json";
export const DEFAULT_FILE = ".mardo-bookmarks.json";

export function safePath(path) {
  return typeof path === "string" && !!path && !path.startsWith("~/") &&
    !/^[a-z][\w+.-]*:|[\\\x00-\x1f\x7f]|%(?:25)*(?:00|2e|2f|5c)/i.test(path) &&
    path.split("/").every(p => p && p !== "." && p !== ".." && p.toLowerCase() !== ".git");
}

// Compare macOS path spellings without changing the original JSON or using
// offsets from normalized text to slice a decomposed filename.
export function pathKey(path) {
  return typeof path === "string" ? path.normalize("NFC").toLowerCase() : path;
}

// Match the normalization used by heading and block lookup. Keep the original
// spelling in the file, including any pre-existing duplicate pins.
export function pinKey(pin) {
  return typeof pin === "string" ? pathKey(pin.trim().replace(/\s+/g, " ")) : pin;
}

export function relative(root, path) {
  if (typeof root !== "string" || !root || typeof path !== "string") return null;
  if (path.startsWith("/")) {
    const prefix = root.endsWith("/") ? root : root + "/";
    const parts = path.split("/");
    const count = prefix.split("/").length - 1;
    if (parts.length <= count || pathKey(parts.slice(0,count).join("/") + "/") !== pathKey(prefix)) return null;
    path = parts.slice(count).join("/");
  }
  return safePath(path) ? path : null;
}

export function storePath(value) {
  const name = value === undefined ? DEFAULT_FILE : value;
  if (!safePath(name) || !/\.json$/i.test(name)) throw Error("Choose a vault-relative .json file.");
  return name;
}

function validate(item, depth) {
  if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.type !== "string")
    throw Error("Invalid bookmark entry.");
  if (depth > 128) throw Error("Bookmark nesting exceeds 128 levels.");
  if (item.type === "group") {
    if (!Array.isArray(item.items)) throw Error("Invalid bookmark group.");
    for (const child of item.items) validate(child, depth + 1);
  }
  // Broken targets and future item types remain visible and round-trip unchanged.
}

// JSON.parse can produce Infinity for a syntactically valid exponent. Refuse
// the edit before serialization can silently turn that field into null.
function jsonField(key, value) {
  if (this[key] !== value) throw Error("Lossy bookmark conversion in " + key);
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      Number.isFinite(value) || Array.isArray(value) ||
      (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)) return value;
  throw Error("Non-JSON bookmark value in " + key);
}

export function parse(text) {
  let doc;
  try { doc = JSON.parse(text.replace(/^\uFEFF/, ""), jsonField); }
  catch (_) { throw Error("Malformed bookmarks JSON. Fix the source file and reload."); }
  if (!doc || !Array.isArray(doc.items)) throw Error("Expected a bookmarks object with an items array.");
  for (const item of doc.items) validate(item, 1);
  return doc;
}

export function recover(text) {
  try { return {doc: parse(text), error: null}; }
  catch (e) { return {doc: {items: []}, error: e.message}; }
}

export function serialize(doc) {
  return JSON.stringify(doc, jsonField, 2) + "\n";
}

const string = value => typeof value === "string" ? value : "";

export function detail(item) {
  return (string(item.path) + string(item.subpath) || string(item.query)) + suffix(item);
}

function suffix(item) {
  return item.subpath && Number.isSafeInteger(item.mardoOccurrence) && item.mardoOccurrence > 1
    ? " · occurrence " + item.mardoOccurrence : "";
}

export function label(item) {
  if (typeof item.title === "string" && item.title.trim()) return item.title;
  if (item.type === "search") return string(item.query) || "Empty search";
  if (item.type === "graph") return "Graph";
  if (item.type === "group") return "Untitled group";
  if (typeof item.path === "string") return item.path.split("/").pop() + string(item.subpath) + suffix(item);
  return item.type;
}

export function walk(doc) {
  const rows = [];
  function visit(list, prefix, depth) {
    list.forEach((item, index) => {
      const key = prefix + index;
      rows.push({item, key, depth});
      if (item.type === "group") visit(item.items, key + ".", depth + 1);
    });
  }
  visit(doc.items, "", 0);
  return rows;
}

function children(doc, parent) {
  if (parent === "") return doc.items;
  const node = get(doc, parent);
  if (node.type !== "group") throw Error("Choose a group.");
  return node.items;
}

function locate(doc, key) {
  if (typeof key !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*$/.test(key))
    throw Error("Invalid bookmark key.");
  const parts = key.split(".");
  let list = doc.items;
  for (let i = 0; i < parts.length; i++) {
    const index = Number(parts[i]);
    if (index >= list.length) throw Error("Bookmark has changed.");
    if (i === parts.length - 1) return {list, index};
    if (list[index].type !== "group") throw Error("Choose a group.");
    list = list[index].items;
  }
}

export function get(doc, key) {
  const {list, index} = locate(doc, key);
  return list[index];
}

function identity(item) {
  switch (item.type) {
    case "file": case "folder": return JSON.stringify([item.type, pathKey(item.path), pinKey(item.subpath || ""),
      item.subpath ? item.mardoOccurrence ?? 1 : 1]);
    case "search": return JSON.stringify(["search", item.query]);
    case "group": return JSON.stringify(["group", item.title]);
    case "graph": return JSON.stringify(["graph", item.title, item.options, item.query]);
    default: return JSON.stringify(item);
  }
}

// Omit parent for a vault-wide membership query. Edits always supply the
// destination (including "" for the root) and check siblings only.
export function duplicate(doc, item, parent) {
  const id = identity(item);
  if (parent === undefined && item.type !== "group") return walk(doc).some(row => identity(row.item) === id);
  return children(doc, parent || "").some(x => identity(x) === id);
}

export function add(doc, fields, parent = "") {
  const list = children(doc, parent);
  const item = {ctime: Date.now(), ...fields};
  if (item.type === "group") {
    if (typeof item.title !== "string" || !item.title.trim()) throw Error("Enter a group title.");
    item.items = [];
  } else if (item.type === "file" || item.type === "folder") {
    if (!safePath(item.path)) throw Error("Choose a path inside this vault.");
    if (item.subpath && (item.type !== "file" || !/^#.+$/.test(item.subpath))) throw Error("Invalid pin.");
  } else if (item.type === "search" && (typeof item.query !== "string" || !item.query.trim())) {
    throw Error("Enter a search query.");
  }
  validate(item, parent ? parent.split(".").length + 1 : 1);
  if (duplicate(doc, item, parent)) throw Error("Already bookmarked.");
  list.push(item);
  return item;
}

export function remove(doc, key) {
  const {list, index} = locate(doc, key);
  return list.splice(index, 1)[0];
}

// Resolve both siblings before splicing. Removing the source can shift the
// destination's ancestors, even when the two lists differ.
export function move(doc, key, target = "", position = "inside") {
  const src = locate(doc, key);
  if (key === target || target.startsWith(key + ".")) throw Error("Cannot move a group into itself.");
  let list, index;
  if (position === "inside") {
    list = children(doc, target);
    index = list.length;
  } else {
    if (position !== "before" && position !== "after") throw Error("Invalid drop.");
    const dest = locate(doc, target);
    list = dest.list;
    index = dest.index + (position === "after" ? 1 : 0);
  }
  const item = src.list[src.index];
  const depth = target ? target.split(".").length : 0;
  validate(item, depth + (position === "inside" ? 1 : 0));
  if (src.list !== list) {
    const id = identity(item);
    if (list.some(x => identity(x) === id)) throw Error("Already bookmarked.");
  }
  if (src.list === list && src.index < index) index--;
  src.list.splice(src.index, 1);
  list.splice(index, 0, item);
}

function changePaths(doc, replacement) {
  const edits = [];
  function visit(list) {
    const seen = new Map();
    for (const item of list) {
      if (item.type === "group") { visit(item.items); continue; }
      if ((item.type !== "file" && item.type !== "folder") || !safePath(item.path)) continue;
      const path = replacement(item) || item.path;
      const id = identity(item);
      const next = path === item.path ? id : identity({...item,path});
      // Already duplicated upstream rows must survive a rename together.
      if (seen.has(next) && seen.get(next) !== id) throw Error("Already bookmarked.");
      seen.set(next,id);
      if (path !== item.path) edits.push([item,path]);
    }
  }
  visit(doc.items);
  for (const [item,path] of edits) item.path = path;
  return edits.length;
}

// A batch of watcher events is simultaneous. Never feed a renamed path back
// into the next pair, or walk the entire tree once per file.
export function repairFiles(doc, pairs, folders = []) {
  const names = new Map(), dirs = new Map();
  for (const [entries, map] of [[pairs, names], [folders, dirs]]) {
    for (const [from,to] of entries) {
      if (!safePath(from) || !safePath(to)) throw Error("Invalid vault path.");
      if (from !== to) map.set(pathKey(from),to);
    }
  }
  return changePaths(doc,item => {
    const key = pathKey(item.path);
    if (item.type === "file" && names.has(key)) return names.get(key);
    if (!dirs.size) return;
    // Prefer the most specific moved ancestor, retaining the original Unicode
    // spelling of every segment below it.
    const parts = item.path.split("/");
    let prefix = key;
    for (let depth = parts.length; depth; depth--) {
      if (dirs.has(prefix)) return [dirs.get(prefix), ...parts.slice(depth)].join("/");
      prefix = prefix.slice(0, prefix.lastIndexOf("/"));
    }
  });
}

export function repair(doc, from, to, folder = false) {
  return folder ? repairFiles(doc,[],[[from,to]]) : repairFiles(doc,[[from,to]]);
}

// Merge into a fresh model. Preserve the destination's metadata on conflicts.
export function merge(doc, source) {
  const out = parse(serialize(doc));
  let added = 0;
  function metadata(dst, src) {
    for (const field of Object.keys(src)) {
      if (!Object.prototype.hasOwnProperty.call(dst, field))
        Object.defineProperty(dst, field, {value: src[field], enumerable: true, writable: true, configurable: true});
    }
  }
  function combine(dst, src) {
    metadata(dst,src);
    const siblings = new Map(dst.items.map(x => [identity(x),x]));
    for (const child of src.items) {
      const id = identity(child);
      let match = siblings.get(id);
      if (!match) {
        match = child.type === "group" ? {items: []} : {};
        siblings.set(id,match);
        dst.items.push(match);
        added++;
      }
      if (child.type === "group") combine(match,child);
      else metadata(match,child);
    }
  }
  combine(out, source);
  return {doc: out, added};
}
