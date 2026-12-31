import {detail, label, walk} from "./store.js";

export function treeData(doc, issues) {
  return walk(doc).map(({item, key, depth}) => ({
    key, depth, kind: item.type, title: label(item),
    detail: detail(item),
    problem: issues.get(key) || ""
  }));
}

// Static markup only. Titles, paths, messages and queries go to Text nodes
// or DOM properties. Nothing from the vault is parsed as HTML.
export const sidebar = `
<style>
.vb {display:flex; flex-direction:column; height:100vh; font:13px var(--mardo-font); color:var(--mardo-text);outline:none}
.vb header {padding:12px 10px 7px; display:flex; flex-wrap:wrap; align-items:center; gap:4px}
.vb strong {flex:auto; font-size:14px}
.vb button {background:none; color:inherit; font:inherit; border:0; padding:4px; border-radius:5px; cursor:pointer}
.vb button:hover,.vb [aria-selected=true] {background:var(--mardo-highlight)}
.vb footer {display:flex; flex-wrap:wrap; gap:4px; border-top:1px solid var(--mardo-border); padding:7px}
.vb .status {padding:0 12px 8px; color:var(--mardo-muted); overflow-wrap:anywhere; font-size:12px}
.vb .view {overflow:auto; flex:1; position:relative}
.vb .row {position:absolute; inset:0 4px auto; height:42px; display:flex; align-items:center; gap:6px;
 contain:layout style paint; will-change:transform; border-radius:5px; cursor:default; box-sizing:border-box}
.vb .row[hidden] {display:none}
.vb .row:hover {background:color-mix(in srgb,var(--mardo-accent) 10%,transparent)}
.vb .indent {height:100%; background:repeating-linear-gradient(90deg,transparent 0 9px,var(--mardo-border) 9px 10px,transparent 10px 13px)}
.vb .label {min-width:0; flex:1}
.vb .label>* {display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis}
.vb small {color:var(--mardo-muted);font-size:11px}
.vb .warn small {color:var(--mardo-error)}
.vb .mark {width:20px; font-size:11px; text-align:center; color:var(--mardo-accent)}
.vb .before {box-shadow:inset 0 2px var(--mardo-accent)}
.vb .after {box-shadow:inset 0 -2px var(--mardo-accent)}
.vb .inside {outline:2px solid var(--mardo-accent); outline-offset:-2px}
</style>
<section class="vb" tabindex="0" aria-label="Vault bookmarks">
<header><strong>Bookmarks</strong><button id="jump">Jump</button><button id="note">+ Note</button><button id="group">+ Group</button></header>
<div class="status" role="status"></div>
<div class="view" role="tree"><div class="pad"></div></div>
<footer><button id="audit">Audit</button><button id="rename">Title</button><button id="move">Move</button><button id="repair">Repair</button><button id="retarget">Retarget</button><button id="remove">Remove</button></footer>
</section>
<script>
(${initSidebar})(document, mardo, requestAnimationFrame, ResizeObserver);
</script>`;

// Keep the WebView entry point self-contained so the DOM fixture can run it directly.
export function initSidebar(document, mardo, requestAnimationFrame, ResizeObserver) {
 const root = document.querySelector('.vb'), host = root.closest('mardo-item');
 const view = root.querySelector('.view'), pad = root.querySelector('.pad'), height = 42;
 const status = root.querySelector('.status').appendChild(document.createTextNode(''));
 const pool = [], closed = new Set();
 let rows = [], data = {rows:[]}, selected = '', active = -1, dragging = '', drop = '', zone = '';
 let dirty = 0, preview = '', scrollTo = -1, origin = 0;
 function invalidate(flag) {
   if (!dirty) requestAnimationFrame(frame);
   dirty |= flag;
 }
 function send(action, key, extra) {
   mardo.send({id:host.getAttribute('item'), data:{action,key,revision:data.revision,...extra}});
 }
 function rebuild() {
   rows = [];
   let hide = Infinity;
   for (const r of data.rows) {
     if (r.depth > hide) continue;
     hide = closed.has(r.key) ? r.depth : Infinity;
     rows.push(r);
   }
   active = rows.findIndex(r => r.key === selected);
   invalidate(2);
 }
 function update() {
   if (!host.data) return;
   if (host.data.revision !== data.revision) {
     closed.clear(); selected = preview = dragging = drop = '';
   }
   data = host.data;
   rebuild();
 }
 function addSlot() {
   const el = document.createElement('div');
   el.setAttribute('role','treeitem'); el.draggable = true;
   function append(parent, name, cls) {
     const n = parent.appendChild(document.createElement(name)); n.className = cls; return n;
   }
   function node(parent) { return parent.appendChild(document.createTextNode('')); }
   const indent = append(el,'i','indent'), mark = node(append(el,'span','mark'));
   const label = append(el,'span','label'), name = node(append(label,'span','')), info = node(append(label,'small',''));
   view.appendChild(el);
   pool.push({el,indent,mark,name,info});
 }
 function frame() {
   const h = view.clientHeight, top = view.scrollTop, viewTop = view.getBoundingClientRect().top, flags = dirty;
   dirty = 0;
   while (pool.length < Math.ceil(h / height) + 8) addSlot();
   if (flags & 2) {
     pad.style.height = rows.length * height + 'px';
     status.nodeValue = data.status || (rows.length ? 'Click to preview · Enter to open' : 'Add a note or import bookmarks.');
   }
   let y = Math.min(top,Math.max(0, rows.length*height-h));
   if (scrollTo >= 0) {
     y = Math.max(0,Math.min(scrollTo*height,Math.max(y,(scrollTo+1)*height-h)));
     view.scrollTop = y; scrollTo = -1;
   }
   origin = viewTop-y;
   const first = Math.max(0,Math.floor(y/height)-3);
   for (let i=first; i<first+pool.length; i++) {
     const slot = pool[i%pool.length], r = rows[i], el = slot.el;
     if (slot.index === i && flags === 1) continue;
     slot.index = i; el.index = i; el.hidden = !r; el.row = r;
     if (!r) continue;
     el.style.transform = 'translate3d(0,' + i*height + 'px,0)';
     el.className = 'row' + (r.problem ? ' warn':'') + (r.key === drop ? ' '+zone:'');
     el.setAttribute('aria-level', r.depth+1);
     el.setAttribute('aria-selected', i === active);
     slot.indent.style.width = Math.min(8,r.depth)*13+'px';
     const group = r.kind === 'group';
     if (group) el.setAttribute('aria-expanded', !closed.has(r.key));
     else el.removeAttribute('aria-expanded');
     slot.mark.nodeValue = group ? (closed.has(r.key) ? '▸':'▾') :
       r.kind === 'folder' ? '▤' : r.kind === 'search' ? '⌕' : r.kind === 'graph' ? '◉' :
       /\.(md|mdown|markdown)(#|$)/i.test(r.detail) ? 'MD' : '•';
     slot.name.nodeValue = r.title;
     slot.info.nodeValue = r.problem || (r.detail !== r.title ? r.detail : '');
     el.title = r.title + ' ' + r.detail + ' ' + r.problem;
   }
   if (preview) { send('preview',preview); preview = ''; }
 }
 function choose(r, browse) {
   selected = r.key; active = rows.indexOf(r);
   preview = browse && r.kind === 'file' ? selected : '';
   invalidate(4);
 }
 function toggle(r) {
   if (closed.has(r.key)) closed.delete(r.key); else closed.add(r.key);
   rebuild();
 }
 function row(e) { const el = e.target.closest('.row'); return el && el.row; }
 root.addEventListener('mousedown', e => { if (!e.target.closest('button')) root.focus({preventScroll:true}); });
 root.addEventListener('click', e => {
   const button = e.target.closest('button'), r = row(e);
   if (button) { send(button.id,selected); return; }
   if (!r) return;
   choose(r,true);
   if (r.kind === 'group') toggle(r);
   else if (r.kind !== 'file') send('open',r.key);
 });
 root.addEventListener('dblclick', e => {
   const r = row(e);
   if (r && r.kind === 'file') { preview = ''; send('open',r.key); }
 });
 document.addEventListener('keydown', e => {
   if (!root.contains(document.activeElement) || e.target.closest('input,button,textarea') || !rows.length) return;
   const r = rows[active];
   if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
     choose(rows[Math.min(rows.length-1,Math.max(0,active+(e.key==='ArrowDown'?1:-1)))],true);
     scrollTo = active;
   } else if (r && e.key === 'Enter') {
     if (r.kind === 'group') toggle(r); else { preview=''; send('open',r.key); }
   } else if (r && r.kind === 'group' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
     if (closed.has(selected) === (e.key === 'ArrowRight')) toggle(r);
   } else return;
   e.preventDefault(); e.stopPropagation();
 });
 view.addEventListener('dragstart', e => {
   const r = row(e); if (!r) return;
   dragging = r.key; e.dataTransfer.setData('text/plain',r.key); e.dataTransfer.effectAllowed = 'move';
 });
 view.addEventListener('dragover', e => {
   if (!dragging) return;
   e.preventDefault();
   const r = row(e), part = r ? (e.clientY-origin)/height-e.target.closest('.row').index : 0;
   drop = r ? r.key : '';
   zone = !r || (r.kind === 'group' && part > .25 && part < .75) ? 'inside' : part < .5 ? 'before' : 'after';
   invalidate(4);
 });
 view.addEventListener('drop', e => {
   if (dragging) { e.preventDefault(); send('drop',dragging,{target:drop,position:zone}); }
   dragging = drop = ''; invalidate(4);
 });
 view.addEventListener('dragend', () => { dragging = drop = ''; invalidate(4); });
 view.addEventListener('scroll', () => invalidate(1), {passive:true});
 new ResizeObserver(() => invalidate(1)).observe(view);
 host.addEventListener('mardodata',update); update();
}
