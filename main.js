import {add, detail, duplicate, get, label, merge, move, OBSIDIAN, parse, pathKey, relative, remove, repair, repairFiles, safePath, serialize, storePath, walk} from "./lib/store.js";
import {audit, currentTarget, directory, exists, indexNote, listedPath, readDir, resolve} from "./lib/audit.js";
import {findRenames, load, save, watchParents} from "./lib/file.js";
import {searchVault} from "./lib/search.js";
import {sidebar, treeData} from "./lib/sidebar.js";

function rowsFor(doc, groups) {
  const choices = [], trail = [];
  for (const {key, item, depth} of walk(doc)) {
    trail.length = depth;
    const prefix = depth ? trail.join(" / ") + " · " : "";
    if (item.type === "group") trail.push(label(item));
    if ((item.type === "group") !== groups) continue;
    choices.push({title: "  ".repeat(depth) + label(item),
      detail: prefix + (detail(item) || item.type), data: {key}});
  }
  return choices;
}

export function onLoad({mardo, settings = {}}) {
  const windows = new Map(), editors = new Map(), vaults = new Map();
  let scene = [], dirty = true, serial = 0, queue = Promise.resolve();

  function publish() {
    const next = [];
    for (const w of windows.values()) {
      const v = w.vault;
      const status = v.error || w.status || v.status;
      const old = w.sidebar && w.sidebar.data;
      if (!old || old.rows !== v.rows || old.revision !== v.revision || old.status !== status) {
        w.sidebar = {id:w.id, kind:"html", at:{window:w.window, place:"left"}, html:sidebar,
          data:{rows:v.rows, revision:v.revision, status}};
      }
      next.push(w.sidebar);
      if (w.picker) next.push(w.picker);
    }
    if (scene.length === next.length && scene.every((item,i) => item === next[i])) return;
    scene = next;
    dirty = true;
  }

  function run(action, window) {
    async function perform() {
      try { await action(); }
      catch (e) {
        for (const w of windows.values()) if (!window || w.window === window) {
          w.status = e.code ? "Mardo could not complete the operation (" + e.code + ")." : e.message;
        }
      }
      publish();
    }
    queue = queue.then(perform, perform);
    return queue;
  }

  function live(root) {
    const open = new Map();
    for (const editor of mardo.appInfo().editors) {
      const info = mardo.editorInfo({editor});
      if (info && pathKey(info.root) === pathKey(root)) open.set(pathKey(relative(root, info.path)), info);
    }
    return open;
  }

  function active(w) {
    const meta=mardo.windowInfo({window:w.window});
    if (!meta || windows.get(w.window)!==w || !mardo.project({root:w.vault.root})) return false;
    const focused=meta.editors?.map(editor=>mardo.editorInfo({editor})).find(info=>info?.focused);
    return (focused?.root || meta.root) === w.vault.root && (!focused || focused.id === w.editor);
  }

  function readLive(info) {
    if (!info || info.capped) return null;
    const now = mardo.editorInfo({editor:info.id});
    if (!now || now.capped || now.path !== info.path || now.root !== info.root) return null;
    const handle = mardo.editor({editor:info.id});
    return handle ? handle.readText({all:true}) : null;
  }

  function replace(v, base, status) {
    v.base = base;
    v.error = "";
    v.status = status;
    v.revision = ++serial;
    v.rows = treeData(base.doc, new Map());
    for (const w of windows.values()) if (w.vault === v) {
      w.picker = null;
      w.status = "";
    }
  }

  async function reload(v, force = false) {
    try {
      v.path = storePath(settings.bookmarksFile);
      const base = await load(v.project, v.path, settings.importObsidianBookmarks !== false);
      if (!force && !v.error && v.base && base.raw === v.base.raw && base.source === v.base.source) return;
      replace(v, base, base.source !== null ? "Using Obsidian bookmarks until the first save." : "");
      v.parents = await watchParents(v.project, base.doc);
    } catch (e) {
      v.error = e.code ? "Cannot read bookmarks (" + e.code + ")." : e.message;
    }
  }

  async function bind(window, editor) {
    const meta = mardo.windowInfo({window});
    if (!meta) { windows.delete(window); return null; }
    const info = editor ? mardo.editorInfo({editor}) : null;
    const focused = info && info.window === window && info.focused ? info :
      meta.editors.map(id => mardo.editorInfo({editor:id})).find(i => i && i.focused);
    const root = (focused && focused.root) || meta.root || (info && info.root);
    const project = root && mardo.project({root});
    if (!project) { windows.delete(window); return null; }
    let v = vaults.get(root);
    if (!v) {
      v = {root, project, rows:[], revision:++serial, parents:new Map(), status:""};
      vaults.set(root, v);
      await reload(v);
    }
    let w = windows.get(window);
    if (!w || w.vault !== v) {
      w = {window, vault:v, id:"vault-"+ ++serial, status:"", picker:null};
      windows.set(window,w);
    }
    w.editor = focused ? focused.id : (editor || meta.editors[0]);
    return w;
  }

  function prune() {
    for (const [root,v] of vaults) {
      if (![...windows.values()].some(w => w.vault === v)) vaults.delete(root);
    }
  }

  async function start() {
    const app = mardo.appInfo();
    for (const editor of app.editors) editors.set(editor, mardo.editorInfo({editor}));
    for (const window of app.windows) await bind(window);
    prune();
  }

  async function commit(v, operation, allowed = () => true) {
    if (v.error || !v.base) throw Error("Fix the bookmarks file before editing.");
    const next = parse(serialize(v.base.doc));
    const status = operation(next);
    const result = await save(v.project, v.path, v.base, next, () =>
      allowed() && !!mardo.project({root:v.root}) && !live(v.root).has(pathKey(v.path)));
    replace(v, result, status || "Bookmarks saved.");
    v.parents = await watchParents(v.project, next, v.parents);
  }

  async function remap(v, pairs, folders = []) {
    if ((!pairs.length && !folders.length) || v.error || !v.base) return;
    const paths = new Set(), dirs = new Set();
    for (const {item} of walk(v.base.doc)) {
      if (item.type === "file") paths.add(pathKey(item.path));
      if (item.type === "folder") dirs.add(pathKey(item.path));
    }
    const changes = pairs.filter(([from]) => paths.has(pathKey(from)));
    const moved = folders.filter(([from]) => dirs.has(pathKey(from)));
    if (changes.length || moved.length) await commit(v, doc => {
      const count = repairFiles(doc,changes,moved);
      return "Updated " + count + " bookmark paths.";
    });
  }

  async function metadata({window,editor}) {
    const prev = editors.get(editor), now = mardo.editorInfo({editor});
    if (now) editors.set(editor, now);
    else editors.delete(editor);
    await bind(window,editor);
    prune();
    if (!prev || !now || prev.root !== now.root || prev.path === now.path) return;
    const v = vaults.get(now.root), from = relative(now.root,prev.path), to = relative(now.root,now.path);
    if (!v || !from || !to) return;
    if (pathKey(from) === pathKey(to)) {
      const entries = await readDir(v.project,directory(to));
      if (listedPath(entries,to) === to && listedPath(entries,from) !== from) await remap(v,[[from,to]]);
    } else if (await exists(v.project,from) === false && await exists(v.project,to)) await remap(v,[[from,to]]);
  }

  async function changed({root,paths}) {
    const v = vaults.get(root);
    if (!v) return;
    const affects = path => paths.some(p => p === "./" || pathKey(p) === pathKey(path) ||
      (p.endsWith("/") && path && pathKey(path).startsWith(pathKey(p))));
    if (v.error || affects(v.path) || (v.base && v.base.raw === null && affects(OBSIDIAN))) await reload(v);
    if (v.error || !v.parents.size || paths.every(p => pathKey(p) === pathKey(v.path))) return;
    const result = await findRenames(v.project,v.parents,paths);
    v.parents = result.next;
    await remap(v,result.pairs,result.folders);
    v.parents = await watchParents(v.project,v.base.doc,v.parents);
  }

  function ask(w, action, placeholder, choices, key = "") {
    w.action = action;
    w.key = key;
    w.picker = {id:"pick-"+ ++serial, kind:"picker", at:{window:w.window}, placeholder,
      mode: choices ? "filter" : "prompt"};
    if (choices) w.picker.choices = choices;
  }

  async function jump(w, item, preview) {
    if (!active(w)) return;
    const {root, project} = w.vault;
    const {type, subpath} = item;
    if (type === "search" && typeof item.query === "string") {
      const open = live(root);
      const result = await searchVault(project,item.query,path => readLive(open.get(pathKey(path))),()=>active(w));
      if (!active(w)) return;
      w.status = result.choices.length + " matches" + (result.partial ? " · Partial search" : "");
      ask(w,"result",item.query,result.choices);
      return;
    }
    if (type !== "file" && type !== "folder") {
      w.status = "Open this " + type + " bookmark in Obsidian.";
      return;
    }
    if (!safePath(item.path)) throw Error("Unsafe bookmark path.");
    const dir = directory(item.path);
    let entries = w.vault.parents.get(pathKey(dir));
    if (!entries) {
      try { entries = await readDir(project,dir); }
      catch (_) { /* An unavailable listing need not prevent opening a known safe path. */ }
    }
    const path = listedPath(entries,item.path,type === "folder") || item.path;
    if (!active(w)) return;
    if (type === "folder") {
      if (!await mardo.revealInFileManager({root,path})) throw Error("Folder unavailable.");
      return;
    }
    const target = {root,path,window:w.window};
    if (subpath) {
      const current = readLive(live(root).get(pathKey(path)));
      const text = current === null ? await project.read({path,range:"all"}) : current;
      const line = text !== null && resolve(indexNote(text),subpath,item.mardoOccurrence);
      if (line) target.line = line;
      else w.status = "Pin unavailable. Opening the note at the top.";
    } else if (item.line && Number.isSafeInteger(item.line) && item.line > 0) target.line = item.line;
    if (!active(w)) return;
    const ok = preview ? await mardo.previewFile(target) : await mardo.openFile({...target,focus:true});
    if (!ok) w.status = "Could not open bookmark.";
  }

  async function candidates(v, key) {
    const item = get(v.base.doc,key);
    if (item.type !== "file" || !safePath(item.path)) throw Error("Choose a note to retarget.");
    const info = live(v.root).get(pathKey(item.path));
    if (info?.capped) throw Error("Note unavailable or too large.");
    const dir = directory(item.path);
    const entries = v.parents.get(pathKey(dir)) || await readDir(v.project,dir);
    const path = listedPath(entries,item.path) || item.path;
    const text = readLive(info) ?? await v.project.read({path,range:"all"});
    if (text == null) throw Error("Repair the file path first.");
    const index = indexNote(text);
    return [...index.headings, ...index.blocks].filter(p => resolve(index,p.subpath,p.occurrence) === p.line)
      .sort((a,b) => a.line-b.line).map(pin =>
        ({title:pin.subpath,detail:item.path+" · line "+pin.line,data:pin}));
  }

  async function command(w, action, key = "", data = {}) {
    if (!w || !active(w)) return;
    const v = w.vault;
    w.status = "";
    if (action === "audit" || v.error) await reload(v);
    if (v.error || !active(w)) return;
    const doc = v.base.doc;
    switch (action) {
      case "audit": {
        const open = live(v.root);
        const result = await audit(v.project,doc,path => readLive(open.get(pathKey(path))));
        v.rows = treeData(doc,new Map(result.issues.map(x => [x.key,x.reason])));
        v.status = result.checked + " checked · " + result.issues.length + " need attention";
        return;
      }
      case "jump": return ask(w,"jump","Jump to bookmark",rowsFor(doc,false));
      case "preview": case "open": return jump(w,get(doc,key),action === "preview");
      case "note": case "heading": case "block": {
        const editor = w.editor;
        const info = editor && mardo.editorInfo({editor});
        const path = info && info.root === v.root && relative(v.root,info.path);
        if (!path) throw Error("Open a saved note inside this vault.");
        const item = {type:"file",path};
        let handle, version;
        if (action !== "note") {
          handle = !info.capped && mardo.editor({editor});
          if (!handle) throw Error("Note unavailable or too large.");
          version = handle.version;
          const line = handle.lineAt({offset:Math.min(...handle.selection())}).line + 1;
          const target = currentTarget(handle.readText({all:true}),line,action === "block");
          item.subpath = target?.subpath;
          if (target?.occurrence) item.mardoOccurrence = target.occurrence;
          if (!item.subpath) throw Error(action === "block" ? "No block ID on this line." : "No heading above the cursor.");
        }
        return commit(v, next => { add(next,item); }, () => {
          const now = mardo.editorInfo({editor});
          return active(w) && now?.path === info.path && (!handle || (!now.capped && handle.version === version));
        });
      }
      case "retarget": {
        if (!key) throw Error("Select a note or saved search first.");
        const item = get(doc,key);
        if (item.type === "search") return ask(w,"revise","Replace query · "+String(item.query || "").slice(0,180),null,key);
        const choices = await candidates(v,key);
        if (!active(w)) return;
        if (!choices.length) throw Error("No headings or block IDs found.");
        return ask(w,action,"Choose a new heading or block",choices,key);
      }
      case "folder": return ask(w,action,"Vault-relative folder path");
      case "group": return ask(w,action,"New group title");
      case "search": return ask(w,action,"Text, file:, path:, tag:, content: or task-todo:");
      case "import": {
        if (pathKey(v.path) === OBSIDIAN) { await reload(v,true); return; }
        const source = await load(v.project,OBSIDIAN,false);
        if (source.raw === null) throw Error("No .obsidian/bookmarks.json in this vault.");
        const result = merge(doc,source.doc);
        return commit(v,next => {
          for (const field of Object.keys(result.doc))
            Object.defineProperty(next,field,{value:result.doc[field],enumerable:true,configurable:true,writable:true});
          return "Imported " + result.added + " new items.";
        },()=>active(w));
      }
      case "drop": return commit(v,next => { move(next,key,data.target,data.position); },()=>active(w));
      case "move": case "rename": case "remove": case "repair": {
        if (!key) throw Error("Select a bookmark first.");
        const item = get(doc,key);
        if (action === "move") return ask(w,action,"Move to group",
          [{title:"Top level",data:{key:""}},...rowsFor(doc,true).filter(c =>
            c.data.key !== key && !c.data.key.startsWith(key+"."))],key);
        if (action === "remove") return ask(w,action,"Remove " + label(item) + "?",
          [{title:"Keep bookmark",data:{remove:false}},{title:"Remove with contents",data:{remove:true}}],key);
        if (action === "repair" && item.type !== "file" && item.type !== "folder") throw Error("Choose a file or folder.");
        return ask(w,action,action === "rename" ? "Display title" : "New vault-relative path",null,key);
      }
    }
  }

  async function pick({window,id,cancelled,data,query}) {
    const w = windows.get(window);
    if (!w || !w.picker || w.picker.id !== id) return;
    const {action,key,vault:v} = w;
    w.picker = null;
    if (cancelled || v.error || !active(w)) return;
    const value = (query || "").trim();
    if (action === "jump") return jump(w,get(v.base.doc,data.key),false);
    if (action === "result") return jump(w,{type:"file",path:data.path,line:data.line},false);
    if (action === "remove" && (!data || !data.remove)) return;
    if (action === "retarget" && !(await candidates(v,key)).some(c =>
      c.data.subpath === data?.subpath && c.data.line === data.line && c.data.occurrence === data.occurrence)) throw Error("Pin changed. Choose again.");
    if (action === "folder" || action === "repair") {
      const folder = action === "folder" || get(v.base.doc,key).type === "folder";
      if (!await exists(v.project,value,folder)) throw Error("Target not found inside this vault.");
    }
    await commit(v,next => {
      if (action === "group") add(next,{type:"group",title:value});
      if (action === "search") {
        if (query?.length > 4096) throw Error("Enter a search of 1–4096 characters.");
        add(next,{type:"search",query});
      }
      if (action === "folder") add(next,{type:"folder",path:value});
      if (action === "remove") remove(next,key);
      if (action === "rename") {
        if (!value) throw Error("Enter a display title.");
        const item = get(next,key);
        if (item.type === "group" && item.title !== value &&
            duplicate(next,{type:"group",title:value},key.split(".").slice(0,-1).join(".")))
          throw Error("Already bookmarked.");
        item.title = value;
      }
      if (action === "revise") {
        if (!value || query.length > 4096) throw Error("Enter a search of 1–4096 characters.");
        const item = get(next,key);
        if (item.query !== query && duplicate(next,{...item,query},key.split(".").slice(0,-1).join(".")))
          throw Error("Already bookmarked.");
        item.query = query;
      }
      if (action === "retarget") {
        const item = get(next,key);
        const proposed = {...item,subpath:data.subpath,mardoOccurrence:data.occurrence};
        if ((item.subpath !== data.subpath || item.mardoOccurrence !== data.occurrence) &&
            duplicate(next,proposed,key.split(".").slice(0,-1).join("."))) throw Error("Already bookmarked.");
        item.subpath = data.subpath;
        if (data.occurrence) item.mardoOccurrence = data.occurrence;
        else delete item.mardoOccurrence;
      }
      if (action === "move") move(next,key,data.key);
      if (action === "repair") {
        const item = get(next,key);
        if (!safePath(item.path)) {
          const parent = key.split(".").slice(0,-1).join(".");
          if (duplicate(next,{...item,path:value},parent)) throw Error("Already bookmarked.");
          item.path = value;
        } else repair(next,item.path,value,item.type === "folder");
      }
    },()=>active(w));
  }

  return {
    on:{
      ready:() => run(start),
      editorLoaded:e => run(() => metadata(e),e.window),
      editorChanged:e => run(() => metadata(e),e.window),
      editorClosed:e => run(() => { editors.delete(e.editor); return bind(e.window); },e.window),
      windowClosed:({window}) => run(() => { windows.delete(window); prune(); },window),
      files:e => run(() => changed(e)),
      settings:() => run(async () => { windows.clear(); vaults.clear(); await start(); }),
      command:e => run(async () => command(await bind(e.window,e.editor),e.command),e.window),
      message:({window,id,data}) => run(() => {
        const w = windows.get(window);
        if (w && w.id === id && data && data.revision === w.vault.revision)
          return command(w,data.action,data.key,data);
      },window),
      pick:e => run(() => pick(e),e.window)
    },
    onRender() {
      if (!dirty) return false;
      dirty = false;
      return scene;
    }
  };
}
