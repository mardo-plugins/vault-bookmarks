# Vault Bookmarks

Offline, app-wide bookmarks for Mardo Plugin API v1. Each active vault has its own tree and JSON file. The plugin uses only `files` and `files:write`. No build, package install, or network connection is needed.

## Start using bookmarks

Run `mardo plugin install mardo.vault-bookmarks`.

Open a saved note inside a project. Run **Bookmark Current Note** to add it to the left sidebar. **Bookmark Current Heading** uses the nearest Markdown heading at or above the cursor. If a heading repeats under a different parent, the later pin can use a qualified path such as `#Delivery#Status`. For identical headings under the same parent, Mardo saves the ordinary Obsidian subpath plus a one-based `mardoOccurrence` when needed. The sidebar identifies the occurrence. Other readers may open the first match. If the order of identical headings changes, use **Retarget** to select the intended line again. **Bookmark Current Block ID** uses an existing `^block-id` at the end of the current line.

- **Quick-Jump to Bookmark** opens a native filter picker. In the sidebar, click a note or use the arrow keys to preview. Double-click or press Enter to open it for editing. A folder opens in the file manager.
- **Create Bookmark Group** adds a group at the top level. Drag a row onto the middle of a group to nest it or onto a row edge to reorder. **Move** also offers a native group picker and a top-level destination. A group cannot move into itself or a descendant.
- **Title** sets a display title. **Remove** asks for confirmation and removes the selected bookmark or group with its contents. Vault notes stay on disk.
- **Bookmark Folder** takes a vault-relative directory. **Bookmark Search** saves the query verbatim. Opening a search looks for literal text in paths and notes, or combines `file:`, `path:`, `tag:`, `content:`, `task:`, `task-todo:` and `task-done:` filters with implicit AND. Try `path:"Client notes" tag:#work -file:Archive task-todo:send`. Tags include common YAML lists and nested tags. Task matches jump to the checkbox. Select a saved search and choose **Retarget** to replace its query in place while keeping the title and group. Open buffers contribute unsaved changes. The picker indicates partial results. A search skips hidden entries and reads at most 200 text files across 10,000 listed entries.

## Choose where to save

| Setting | Default | Behavior |
| --- | --- | --- |
| `bookmarksFile` | `.mardo-bookmarks.json` | Vault-relative JSON destination. Use `.obsidian/bookmarks.json` to share one file with Obsidian. |
| `importObsidianBookmarks` | `true` | If the destination is missing, start with the Obsidian tree in memory. The first intentional change saves it to the configured destination. |

**Import .obsidian/bookmarks.json** merges same-name groups. Each group and the top level can bookmark the same note independently. Within one group, each distinct heading or block is a separate target. When a target already exists, import keeps destination values and adds missing fields. When both paths refer to the same file, the command reloads it. Imported groups, titles, `ctime`, heading and block subpaths, search queries, graph options and unknown JSON fields survive a normal read/write cycle. UI keys are never written to the file. A normal save retains the input BOM and CRLF convention. Repeating an import skips a byte-identical write.

Mardo v1 has no native Obsidian graph viewer or full query interpreter. Graph entries remain available for Obsidian, and advanced search expressions are preserved even when the local literal search cannot evaluate them.

Close an open bookmarks JSON editor before making changes. The plugin checks the original bytes again before writing, uses create mode for a missing file, and respects refused writes. Avoid simultaneous edits from another application. Mardo v1 limits a project read to 1 MiB. If indentation pushes the file over that limit, the plugin tries compact JSON and refuses the save if it still exceeds the limit. If JSON is malformed, fix the source and run **Audit Bookmarks** to reload. The plugin never replaces a malformed file with an empty tree.

## Audit and repair

**Audit Bookmarks** checks paths, folders, ATX and Setext headings, and Obsidian block IDs. It checks open buffers when available and reads each pinned note once per audit. A missing exact filename can resolve to a unique case-insensitive, Unicode-normalized match. If a directory lookup fails, the audit checks its ancestors for the original spelling. Missing and unreadable targets stay in the tree with a reason.

Duplicate checks for heading and block pins use the same case, Unicode and whitespace normalization as navigation. Existing duplicate entries keep their original spelling on disk. A leading horizontal rule without a closing YAML delimiter leaves subsequent headings and blocks searchable.

An open editor rename updates matching paths when the old file has disappeared and the new one exists. For closed files, watcher hints can identify a move when creation time, modification time and nonzero size uniquely match across the affected listings. A bookmarked folder and its descendants follow a move when the watcher reports both names together and the directory metadata matches uniquely. Filesystem metadata can be ambiguous. Review automatic repairs after bulk moves. Use **Repair** on a selected file or folder for a manual path update. Folder repairs include descendants. Select the stale pin, choose **Retarget**, then select a heading or block from the live note. This keeps the title, original timestamp, position and group. Quick-Jump includes the group trail for distinguishing similar titles.

## Local verification

Run from the parent of this directory with a recent Node.js or Apple's JavaScriptCore shell.

The workflow suite exercises every command and setting against a changing vault, reports warm timings and uses the system `xmllint` in Node to validate normalized HTML fragments.

```sh
node vault-bookmarks/test/run.mjs
node vault-bookmarks/test/edge-cases.test.mjs
node vault-bookmarks/test/property.test.mjs
node vault-bookmarks/test/workflow-parity.test.mjs
node vault-bookmarks/test/critic-torture.test.mjs
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc --watchdog=5000 -m vault-bookmarks/test/run.mjs
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc --watchdog=5000 -m vault-bookmarks/test/edge-cases.test.mjs
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc --watchdog=5000 -m vault-bookmarks/test/property.test.mjs
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc --watchdog=5000 -m vault-bookmarks/test/workflow-parity.test.mjs
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc --watchdog=5000 -m vault-bookmarks/test/critic-torture.test.mjs
```

The property suite generates 512 bookmark trees. It checks Obsidian JSON round trips, rename and deletion events, rendered text, and audit results against an independent vault inventory.

Tests exercise the real ES modules with in-memory v1 handles and a small WebView fixture. The original benchmark audits 2,000 distinct notes. The edge suite times loading, auditing, Quick-Jump choice creation, a simulated case-insensitive filter and serialization for 5,000 pins across 200 groups up to 20 levels deep. It opens a result and checks a compact save and reload. Timings exclude disk access, native picker execution, IPC and WebKit painting.
