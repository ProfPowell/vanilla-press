/**
 * The Examples section's rules, pure (no DOM): the folder tree, the filter, the
 * selected file's facts. Tested in Node.
 *
 * @module examples-view
 */

/**
 * Show the rail entry only for a site that has example folders.
 * @param {Array<{ dir: string, at: string }>|undefined} roots
 */
export const showRail = (roots) => Array.isArray(roots) && roots.length > 0;

/**
 * Files whose address contains the query (case ignored). A blank query keeps all.
 * @param {Array<{ address: string }>} files
 * @param {string} query
 */
export function filterFiles(files, query) {
  const q = String(query || '').trim().toLowerCase();
  return q ? files.filter((f) => f.address.toLowerCase().includes(q)) : files;
}

/**
 * The files as a folder tree. Each folder: { name, path, folders, files, count };
 * each file: { name, address, size, mtime }. Folders and files are sorted by name.
 * @param {Array<{ address: string, size: number, mtime: string }>} files
 */
export function folderTree(files) {
  const make = (name, path) => ({ name, path, folders: [], files: [], count: 0 });
  const top = make('', '');
  for (const f of files) {
    const parts = f.address.split('/').filter(Boolean);
    const name = parts.pop();
    let node = top;
    node.count += 1;
    for (const part of parts) {
      let next = node.folders.find((d) => d.name === part);
      if (!next) { next = make(part, `${node.path}/${part}`); node.folders.push(next); }
      node = next;
      node.count += 1;
    }
    node.files.push({ name, address: f.address, size: f.size, mtime: f.mtime });
  }
  const order = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const sort = (n) => { n.folders.sort(order); n.files.sort(order); n.folders.forEach(sort); };
  sort(top);
  return top;
}

/** "10 bytes", "2.0 KB", "1.0 MB". */
export function sizeText(size) {
  if (size < 1024) return `${size} ${size === 1 ? 'byte' : 'bytes'}`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

/**
 * The link that opens a file in VS Code, or null when its path is not known.
 * @param {string|null|undefined} abs - absolute path
 */
export const vscodeHref = (abs) => (abs ? `vscode://file${encodeURI(abs)}` : null);

/**
 * What the detail panel shows for a file read from the API.
 * @param {{ address: string, text: string, size: number, mtime: string, abs?: string|null }} file
 */
export function fileDetail(file) {
  const d = new Date(file.mtime);
  return {
    address: file.address,
    sizeText: sizeText(file.size),
    modified: Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
    text: file.text,
    vscode: vscodeHref(file.abs),
  };
}
