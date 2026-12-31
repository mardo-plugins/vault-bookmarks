import {markdownRows} from "./markdown.js";
import {safePath} from "./store.js";

// Keep unqualified text literal. Operator queries use an implicit AND.
const operator = /^(file|path|tag|content|task|task-todo|task-done):/i;
function terms(query) {
  const s = query.trim().toLowerCase();
  if (!s || s.length > 4096) throw Error("Enter a search of 1–4096 characters.");
  const parts = /(?:^|\s)-?(?:file|path|tag|content|task|task-todo|task-done):/.test(s)
    ? s.match(/(?:[^\s"]|"[^"]*")+/g) : [s];
  if (!parts || parts.length > 32 || (s.match(/"/g) || []).length % 2) throw Error("Check quotes and search terms.");
  return parts.map(part => {
    const negative = part.startsWith("-") && (parts.length > 1 || operator.test(part.slice(1)));
    const text = negative ? part.slice(1) : part;
    const match = operator.exec(text);
    const kind = match ? match[1] : "any";
    let value = text.slice(match ? match[0].length : 0).replace(/^"|"$/g,"");
    if (kind === "tag") value = value.replace(/^#/,"");
    if (!value) throw Error("Missing search term.");
    return {kind, value, negative};
  });
}

// A code span closes on an equal-width run. An unmatched opener must
// leave real tags later in the line searchable.
function maskInline(line) {
  if (!line.includes("`")) return line;
  const last = new Map();
  for (const m of line.matchAll(/`+/g)) last.set(m[0].length,m.index);
  let start=0, width=0, result="";
  for (const m of line.matchAll(/`+/g)) {
    const n=m[0].length;
    if (width === n) {
      start=m.index+n;
      width=0;
    } else if (!width && m.index < last.get(n)) {
      let i=m.index;
      while (i && line[i-1] === "\\") i--;
      if ((m.index-i)%2) continue;
      result+=line.slice(start,m.index)+" ";
      width=n;
    }
  }
  return result+line.slice(start);
}

function bodyMatch(lines, rows, kind, value) {
  if (kind === "any" || kind === "content") return lines.findIndex(line => line.includes(value)) + 1;
  const tag = name => name === value || name.startsWith(value+"/");
  let list=false;
  for (let i=0; i<lines.length; i++) {
    const row=rows[i];
    if (!row) continue;
    const line=row.text;
    if (row.yaml) {
      if (kind !== "tag" || !line.trim() || line.trimStart().startsWith("#")) continue;
      const start = /^tags?:[ \t]*/.exec(line);
      if (!start && !(list && /^[ \t]*- /.test(line))) { list = false; continue; }
      list = true;
      const content = line.slice(start?.[0].length || 0).replace(/[ \t]#.*$/,"");
      if (content.split(/[\s,'"\[\]#]+/).some(tag)) return i+1;
      continue;
    }
    if (kind === "tag") {
      const plain = row.plain ?? (row.plain=maskInline(line));
      for (const token of plain.matchAll(/(?:^|[\s([{>,;\]])#([\p{L}\p{M}\p{N}_/-]+)/gu)) if (tag(token[1])) return i+1;
    } else {
      const task = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t](.*)$/.exec(line);
      if (task && (kind === "task" || (kind === "task-done" ? task[1] === "x" : task[1] === " ")) &&
          task[2].includes(value)) return i+1;
    }
  }
  return 0;
}

export async function searchVault(project, query, live = () => null, active = () => true) {
  const filters = terms(query);
  const choices = [], dirs = [""];
  let listed = 0, reads = 0, partial = false;
  let cursor=0;
  while (cursor < dirs.length && listed < 10000 && active()) {
    const dir = dirs[cursor++];
    let entries;
    try { entries = await project.list({dir}); } catch (_) { partial = true; continue; }
    files: for (const e of entries || []) {
      if (++listed > 10000) { partial = true; break; }
      const path = (dir ? dir + "/" : "") + e.name;
      if (!safePath(path) || e.name.startsWith(".")) continue;
      if (e.dir) { dirs.push(path); continue; }
      let line = 0;
      const pending = [];
      for (const term of filters) {
        const {kind,value,negative} = term;
        const match = (kind === "file" ? e.name : path).toLowerCase().includes(value);
        if (kind === "file" || kind === "path" || (kind === "any" && match)) {
          if (match === negative) continue files;
        } else pending.push(term);
      }
      if (pending.length) {
        if (!/\.(md|markdown|mdown|txt)$/i.test(path)) continue;
        if (!active() || reads++ >= 200) { partial = true; continue; }
        try {
          const body = live(path) ?? await project.read({path, range:"all"});
          if (body == null || body.length > 1048576) { partial = true; continue; }
          const lines = body.replace(/^\uFEFF/,"").toLowerCase().split(/\r\n?|\n/);
          const rows=pending.some(t=>t.kind==="tag" || t.kind.startsWith("task")) ? markdownRows(lines) : null;
          for (const {kind,value,negative} of pending) {
            const at = bodyMatch(lines,rows,kind,value);
            if (!!at === negative) continue files;
            if (at && (!line || kind.startsWith("task"))) line = at;
          }
        } catch (_) { partial = true; continue; }
      }
      choices.push({title:e.name,detail:path,data:{path,line}});
    }
  }
  return {choices,partial:partial || cursor < dirs.length};
}
