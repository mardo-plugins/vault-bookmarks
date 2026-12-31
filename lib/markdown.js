// One structural pass for pin indexing and saved tag/task searches. Keep
// one slot per source line, including skipped lines, for native navigation.
export function markdownRows(lines) {
  const rows = new Array(lines.length);
  let yaml = /^---[ \t]*$/.test(lines[0]) && lines.some((s,i) => i && /^(?:---|\.\.\.)[ \t]*$/.test(s));
  let fence, comment = false;
  for (let i=0; i<lines.length; i++) {
    const raw = lines[i];
    if (yaml) {
      rows[i] = {yaml:true,text:raw};
      if (i && /^(?:---|\.\.\.)[ \t]*$/.test(raw)) yaml = false;
      continue;
    }
    let start=0, depth=0;
    while (start < raw.length) {
      let next=start;
      while (next-start<3 && raw[next]===" ") next++;
      if (raw[next]!==">") break;
      depth++;
      start=next+1;
      if (raw[start]===" " || raw[start]==="\t") start++;
    }
    let text=raw.slice(start);
    if (fence && (depth < fence.depth || (depth === fence.depth && fence.indent &&
        text.trim() && text.slice(0,fence.indent).trim()))) fence=null;
    if (fence) {
      if (depth === fence.depth) {
        const close = text.slice(fence.indent).trim();
        if (close.startsWith(fence.mark) && /^(?:`+|~+)$/.test(close)) fence=null;
      }
      continue;
    }
    if (!comment) {
      const open=/^( {0,3})(?:((?:[-*+]|\d{1,9}[.)])[ \t]+)(?:\[[ xX]\][ \t]+)?)?(`{3,}|~{3,})(.*)$/s.exec(text);
      if (open && (open[3][0]!=="`" || !open[4].includes("`"))) {
        fence={depth,mark:open[3],indent:open[2] ? open[1].length + open[2].length : 0};
        continue;
      }
    }
    if (comment || text.includes("<!--")) {
      let content="", at=0, end;
      while ((end=text.indexOf(comment ? "-->" : "<!--",at))!==-1) {
        if (!comment) content+=text.slice(at,end);
        at=end+(comment ? 3 : 4);
        comment=!comment;
      }
      text=content+(comment ? "" : text.slice(at));
    }
    if (!/^(?: {4}|\t)/.test(text)) rows[i]={text,depth};
  }
  return rows;
}
