/**
 * What the editor shows under a block that points at an example file.
 * Pure: no DOM, no fetch. The file's text is never stored in the document.
 *
 * @module editor/blocks/example-display
 */

/** Browser-window note for a page the preview can't run. */
export const SERVER_NOTE = "Runs on the live server; the preview can't run it";

const SERVER_EXTS = new Set(['.php', '.pl', '.py', '.cgi']);
const NODE_EXTS = new Set(['.mjs', '.cjs']);

const extOf = (address) => {
  const name = address.slice(address.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};

/**
 * Parse a `lines` spec against a file of `total` lines.
 * `N`, `N-M` or `N-` (1-based, inclusive). Throws a message fit to show.
 * @param {string} spec
 * @param {number} total
 * @returns {{ start: number, end: number }}
 */
export function parseLines(spec, total) {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d*))?\s*$/.exec(String(spec ?? ''));
  if (!m) throw new Error(`Lines "${spec}": write 12, 12-30 or 12-`);
  const start = Number(m[1]);
  const end = !m[2] ? start : m[3] === '' ? total : Number(m[3]);
  if (start < 1) throw new Error(`Lines "${spec}": line numbers start at 1`);
  if (start > total || end > total) throw new Error(`Lines "${spec}" is past the end: the file has ${total} line${total === 1 ? '' : 's'}`);
  if (start > end) throw new Error(`Lines "${spec}": the start is after the end`);
  return { start, end };
}

/** A comma list of line numbers and ranges as a Set of numbers (past-the-end is an error). */
function markedSet(spec, total) {
  const set = new Set();
  for (const part of String(spec).split(',')) {
    if (!part.trim()) continue;
    const { start, end } = parseLines(part, total);
    for (let n = start; n <= end; n++) set.add(n);
  }
  return set;
}

/** The lines of a file's text: one trailing newline doesn't make an empty last line. */
function splitLines(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** `{ error }` for a file that is missing or couldn't be read, else null. */
function fileError(address, file) {
  if (file === null) return `File not found: ${address}`;
  if (file?.error) return file.error;
  return null;
}

/** True for a Node example: .mjs/.cjs, or .js with a package.json in its folder or above (from the file list). */
function isNodeExample(address, addresses) {
  const ext = extOf(address);
  if (NODE_EXTS.has(ext)) return true;
  if (ext !== '.js' || !Array.isArray(addresses)) return false;
  const set = new Set(addresses);
  let dir = address.slice(0, address.lastIndexOf('/'));
  for (;;) {
    if (set.has(`${dir}/package.json`)) return true;
    if (!dir) return false;
    dir = dir.slice(0, dir.lastIndexOf('/'));
  }
}

/**
 * The read-only display model for a block, or null when it names no file.
 * @param {{ tag: string, attrs: Record<string, any>, files: Record<string, {text?: string, error?: string}|null|undefined>,
 *   addresses?: string[] }} input  `files` maps address → file (null: missing); `addresses`: the site's example list
 * @returns {{ kind: 'listing'|'browser'|'playground'|'terminal', address?: string,
 *   lines?: Array<{ n: number, text: string, marked: boolean }>, text?: string, note?: string, open?: boolean,
 *   parts?: Array<{ attr: string, address: string, text?: string, error?: string }>, error?: string }|null}
 */
export function exampleDisplay({ tag, attrs = {}, files = {}, addresses }) {
  const get = (a) => files[a];
  if (tag === 'code-block') {
    const address = attrs.src;
    if (!address) return null;
    const out = { kind: 'listing', address };
    const err = fileError(address, get(address));
    if (err) return { ...out, error: err };
    const all = splitLines(get(address).text);
    try {
      const { start, end } = attrs.lines ? parseLines(attrs.lines, all.length) : { start: 1, end: all.length };
      const marks = attrs['highlight-lines'] ? markedSet(attrs['highlight-lines'], all.length) : new Set();
      out.lines = all.slice(start - 1, end).map((text, i) => ({ n: start + i, text, marked: marks.has(start + i) }));
    } catch (e) {
      out.error = e.message;
    }
    return out;
  }
  if (tag === 'browser-window') {
    const address = attrs.src;
    if (!address) return null;
    const out = { kind: 'browser', address };
    // An external URL is not an example file: shown as is, with an Open link
    if (/^https?:\/\//i.test(address.trim())) return { ...out, external: true, open: true };
    // An example folder: the list holds its index.html
    if (Array.isArray(addresses) && addresses.includes(`${address.replace(/\/+$/, '')}/index.html`)
      && (get(address) == null || get(address).error)) return { ...out, open: true };
    const err = fileError(address, get(address));
    if (err) return { ...out, error: err };
    out.text = get(address).text;
    if (SERVER_EXTS.has(extOf(address)) || isNodeExample(address, addresses)) {
      out.note = SERVER_NOTE;
      out.open = false;
    } else out.open = true;
    return out;
  }
  if (tag === 'code-playground') {
    const parts = ['html-src', 'css-src', 'js-src'].filter((a) => attrs[a]).map((attr) => {
      const address = attrs[attr];
      const err = fileError(address, get(address));
      return err ? { attr, address, error: err } : { attr, address, text: get(address).text };
    });
    return parts.length ? { kind: 'playground', parts } : null;
  }
  if (tag === 'terminal-window') {
    const address = attrs['session-src'];
    if (!address) return null;
    const err = fileError(address, get(address));
    return err ? { kind: 'terminal', address, error: err } : { kind: 'terminal', address, text: get(address).text };
  }
  return null;
}

/** Which attribute-carrying blocks use which files. */
const BROWSER_EXTS = new Set(['.html', '.htm', '.php', '.pl', '.py', '.cgi']);
const PLAYGROUND_EXTS = { 'html-src': ['.html'], 'css-src': ['.css'], 'js-src': ['.js'] };

/**
 * The picker's filter for a block's file attribute.
 * @param {string} tag
 * @param {string} attr
 * @returns {(address: string) => boolean}
 */
export function exampleFilter(tag, attr) {
  if (tag === 'browser-window') return (a) => BROWSER_EXTS.has(extOf(a));
  if (tag === 'code-playground') {
    const exts = PLAYGROUND_EXTS[attr];
    return exts ? (a) => exts.includes(extOf(a)) : () => true;
  }
  if (tag === 'terminal-window') return (a) => ['.session', '.txt'].includes(extOf(a));
  return () => true;
}
