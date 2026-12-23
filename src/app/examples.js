/**
 * A site's example files: real files in the site that code blocks, browser
 * windows, playgrounds and terminals refer to by address. This reads them
 * (never writes): the roots from config/vp.json, a listing, one file's text.
 *
 * An address is `<root.at><path inside root.dir>`, e.g. `/examples/a.js` for
 * `src/examples/a.js` at `/examples/`. A file is an example only if it is at
 * most 1 MB and has no NUL byte in its first 8 KB; dot files and folders and
 * node_modules are never examples.
 *
 * @module app/examples
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { FILE_ATTRS } from '../schema/example-attrs.js';
import { allBlockLists } from '../schema/blocks.js';
import { getAllDocuments } from '../store/content.js';

export const MAX_BYTES = 1_048_576;
export const SNIFF_BYTES = 8192;
export const LIST_CAP = 5000;
const DEFAULT_ROOTS = [{ dir: 'src/examples', at: '/examples/' }];

export class ExampleError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ExampleError';
    this.status = status;
  }
}

const within = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

const normAt = (at) => `/${String(at ?? '/').replace(/^\/+|\/+$/g, '')}${String(at ?? '/').replace(/^\/+|\/+$/g, '') ? '/' : ''}`;

/**
 * The example roots whose folder exists.
 * @param {string} siteDir
 * @returns {Array<{ dir: string, at: string, abs: string }>}
 */
export function exampleRoots(siteDir) {
  let configured = null;
  try {
    const vp = JSON.parse(readFileSync(join(siteDir, 'config', 'vp.json'), 'utf8'));
    if (Array.isArray(vp?.examples)) configured = vp.examples;
  } catch { /* none or unreadable: the default */ }
  const out = [];
  for (const e of configured ?? DEFAULT_ROOTS) {
    if (!e || typeof e.dir !== 'string' || !e.dir) continue;
    const abs = join(siteDir, e.dir);
    if (!within(siteDir, abs)) continue;
    try { if (!statSync(abs).isDirectory()) continue; } catch { continue; }
    out.push({ dir: e.dir, at: normAt(e.at), abs });
  }
  return out;
}

/**
 * Site-relative paths of old files that are not examples: the old `.html` of
 * pages already converted (a page document in content/pages). Derived like
 * cse135's convertedOldFiles, from the site's files without running its code:
 * the old files are the `*.html` names written in config/site-tree.js, kept
 * when `content/pages/<name>.json` exists. Empty without that tree.
 * @param {string} siteDir
 * @returns {Set<string>}
 */
export function skippedFiles(siteDir) {
  const skip = new Set();
  let tree;
  try { tree = readFileSync(join(siteDir, 'config', 'site-tree.js'), 'utf8'); } catch { return skip; }
  const pagesDir = join(siteDir, 'content', 'pages');
  if (!existsSync(pagesDir)) return skip;
  const converted = new Set(readdirSync(pagesDir, { recursive: true })
    .map((f) => String(f).split('\\').join('/'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5)));
  for (const m of tree.matchAll(/(['"`])([A-Za-z0-9][A-Za-z0-9_.-]*)\.html\1/g)) {
    if (converted.has(m[2])) skip.add(`legacy/${m[2]}.html`);
  }
  return skip;
}

/** Is the file's start free of NUL bytes? */
const looksText = (abs) => {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(SNIFF_BYTES);
    const n = readSync(fd, buf, 0, SNIFF_BYTES, 0);
    return !buf.subarray(0, n).includes(0);
  } finally { closeSync(fd); }
};

/** A real file inside the root, text, within the size limit: its stat; else null. */
const exampleStat = (abs, rootReal) => {
  let real;
  try { real = realpathSync(abs); } catch { return null; }
  if (!within(rootReal, real)) return null;
  let st;
  try { st = statSync(real); } catch { return null; }
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  try { if (!looksText(real)) return null; } catch { return null; }
  return st;
};

const skipDir = (name) => name.startsWith('.') || name === 'node_modules';

/**
 * Every example file under the roots.
 * @param {string} siteDir
 * @param {{ cap?: number }} [options] - list cap (tests make it small)
 * @returns {{ roots: Array<{ dir: string, at: string }>, files: Array<{ address: string, size: number, mtime: string }>, truncated: boolean }}
 */
export function listExamples(siteDir, { cap = LIST_CAP } = {}) {
  const roots = exampleRoots(siteDir);
  const skip = skippedFiles(siteDir);
  const files = [];
  const seen = new Set();
  let truncated = false;
  for (const root of roots) {
    let rootReal;
    try { rootReal = realpathSync(root.abs); } catch { continue; }
    const visited = new Set();
    const walk = (dir, rel) => {
      try { const real = realpathSync(dir); if (visited.has(real)) return; visited.add(real); } catch { return; }
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        if (truncated) return;
        if (skipDir(e.name)) continue;
        const abs = join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) {
          try {
            const real = realpathSync(abs);
            if (!within(rootReal, real)) continue;
            isDir = statSync(real).isDirectory();
          } catch { continue; }
        }
        if (isDir) { walk(abs, r); continue; }
        if (skip.has(relative(siteDir, abs).split(sep).join('/'))) continue;
        const st = exampleStat(abs, rootReal);
        if (!st) continue;
        const address = root.at + r;
        if (seen.has(address)) continue;
        if (files.length >= cap) { truncated = true; return; }
        seen.add(address);
        files.push({ address, size: st.size, mtime: st.mtime.toISOString() });
      }
    };
    walk(root.abs, '');
    if (truncated) break;
  }
  return { roots: roots.map(({ dir, at }) => ({ dir, at })), files, truncated };
}

/** The address's segments, or an ExampleError (400) for anything that could climb out. */
const segmentsOf = (address) => {
  if (typeof address !== 'string' || !address.startsWith('/')) throw new ExampleError(400, 'Not an example address');
  if (address.includes('\0')) throw new ExampleError(400, 'Not an example address');
  const segs = address.split(/[\\/]/).filter((s) => s !== '');
  for (const s of segs) {
    let d = s;
    try { d = decodeURIComponent(s); } catch { /* keep as is */ }
    if (s === '..' || d === '..' || /[\\/]/.test(d) || d.includes('\0')) throw new ExampleError(400, 'That path is not allowed');
  }
  return segs;
};

/** The roots that could hold the address, longest `at` first, each with its relative path. */
const candidates = (siteDir, address) => {
  const segs = segmentsOf(address);
  const out = [];
  for (const root of exampleRoots(siteDir)) {
    const atSegs = root.at.split('/').filter(Boolean);
    if (segs.length <= atSegs.length) continue;
    if (!atSegs.every((s, i) => s === segs[i])) continue;
    out.push({ root, atLen: atSegs.length, rel: segs.slice(atSegs.length) });
  }
  return out.sort((a, b) => b.atLen - a.atLen);
};

/**
 * The real path of the file an address names, or null when there is none to give:
 * missing, hidden (dot file or folder, node_modules, by name or through a symlink)
 * or skipped. Throws ExampleError 400 for an address that leaves the roots.
 */
function locate(siteDir, address, skip) {
  const cands = candidates(siteDir, address);
  if (!cands.length) throw new ExampleError(400, 'That address is outside the example folders');
  for (const { root, rel } of cands) {
    if (rel.some(skipDir)) continue;
    const abs = join(root.abs, ...rel);
    if (!within(root.abs, abs)) throw new ExampleError(400, 'That path is not allowed');
    let real, rootReal;
    try { real = realpathSync(abs); rootReal = realpathSync(root.abs); } catch { continue; }
    if (!within(rootReal, real)) throw new ExampleError(400, 'That path is outside the example folder');
    if (relative(rootReal, real).split(sep).some(skipDir)) continue;
    if (skip.has(relative(siteDir, abs).split(sep).join('/'))) continue;
    return real;
  }
  return null;
}

/**
 * The file an address names, or null when none exists, it is hidden or skipped, or
 * it leaves the roots.
 * @param {string} siteDir
 * @param {string} address
 * @returns {string|null} absolute (real) path
 */
export function addressToFile(siteDir, address) {
  try { return locate(siteDir, address, skippedFiles(siteDir)); } catch { return null; }
}

/**
 * Read one example.
 * @param {string} siteDir
 * @param {string} address
 * @returns {{ address: string, text: string, size: number, mtime: string }}
 * @throws {ExampleError} 404 missing, hidden or skipped; 400 outside the roots, `..`, binary, too large
 */
export function readExample(siteDir, address) {
  const real = locate(siteDir, address, skippedFiles(siteDir));
  if (!real) throw new ExampleError(404, `File not found: ${address}`);
  try {
    const st = statSync(real);
    if (!st.isFile()) throw new ExampleError(400, 'That is not a file');
    if (st.size > MAX_BYTES) throw new ExampleError(400, 'That file is larger than 1 MB');
    if (!looksText(real)) throw new ExampleError(400, 'That file is not text');
    return { address, text: readFileSync(real, 'utf8'), size: st.size, mtime: st.mtime.toISOString() };
  } catch (err) {
    if (err instanceof ExampleError) throw err;
    throw new ExampleError(404, `File not found: ${address}`);
  }
}

const LOOSE_ATTR = /(?:^|[\s<])(src|html-src|css-src|js-src|session-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Every example address a block list refers to: component attrs, and attributes written in a component's raw HTML value. */
function referencedAddresses(nodes, out) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'component') {
      const names = FILE_ATTRS[node.tag];
      if (names && node.attrs) for (const n of names) if (typeof node.attrs[n] === 'string') out.add(node.attrs[n]);
      if (typeof node.value === 'string') {
        for (const m of node.value.matchAll(LOOSE_ATTR)) out.add(m[2] ?? m[3]);
      }
    }
    if (Array.isArray(node.children)) referencedAddresses(node.children, out);
  }
}

/**
 * The pages and posts whose blocks refer to an example by address.
 * @param {import('better-sqlite3').Database} db
 * @param {string} address
 * @returns {Array<{ id: string, title: string, collection: string }>}
 */
export function usedOn(db, address) {
  const found = [];
  for (const doc of getAllDocuments(db)) {
    const refs = new Set();
    for (const list of allBlockLists(doc)) referencedAddresses(list, refs);
    if (refs.has(address)) found.push({ id: doc.id, title: doc.meta.title, collection: doc.meta.collection });
  }
  return found;
}
