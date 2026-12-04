/**
 * The alt-text check before Publish and Update: which images in a post have
 * no alt text, and the confirmation that lists them. Pure (no DOM).
 *
 * @module editor/alt-check
 */

import { mediaFileOf, linkedIndex, linkedKey } from '../../../src/media/usage.js';

const BODY = 'Screen readers will announce only the file name. Add alt text in the image block, or mark the image decorative in Media.';

/**
 * Every figure whose alt is '' or absent, unless its library file is marked
 * decorative (alt ''). A linked library item (an Unsplash photo) is matched by
 * its `linkedKey` (the query differs between searches). Other external sources and files not in the library warn.
 * Deduped by src. Without a library list (not an array: the fetch failed or
 * answered something else) there are no warnings, so publishing goes ahead.
 * @param {Array} blocks - the post's block AST
 * @param {Array<{ filename: string, alt: string|null }>|unknown} library
 * @returns {Array<{ src: string, name: string }>}
 */
export function altWarnings(blocks, library) {
  if (!Array.isArray(library)) return [];
  const decorative = new Set(library.filter((m) => m?.alt === '').map((m) => m.filename));
  // A linked item has no /media/ URL: its remote URL names it
  const linked = linkedIndex(library.filter((m) => m?.linked).map((m) => [m.src, m.filename]));
  const found = new Map();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.type === 'figure') {
      const src = node.attrs?.src;
      const alt = node.attrs?.alt;
      if (src && (alt == null || alt === '') && !found.has(src)) {
        const file = mediaFileOf(src) ?? linked.get(linkedKey(src)) ?? null;
        if (!(file && decorative.has(file))) found.set(src, { src, name: file || src });
      }
    }
    if (node.children) walk(node.children);
  };
  walk(blocks);
  return [...found.values()];
}

/**
 * The confirmation for `altWarnings`' result.
 * @param {Array<{ name: string }>} warnings
 * @param {'publish'|'update'} action
 * @returns {{ heading: string, body: string, items: string[], confirm: string, tone: 'primary' }}
 */
export function altWarningText(warnings, action) {
  const n = warnings.length;
  return {
    heading: n === 1 ? 'An image has no alt text' : `${n} images have no alt text`,
    body: BODY,
    items: warnings.map((w) => w.name),
    confirm: action === 'update' ? 'Update anyway' : 'Publish anyway',
    tone: 'primary',
  };
}

/**
 * The confirmation for the publish warnings about media more restricted than
 * the post (the server's `accessWarnings`): those files are left out of the public site.
 * @param {Array<{ filename: string, access: string }>} warnings
 * @param {'publish'|'update'} action
 * @returns {{ heading: string, body: string, items: string[], confirm: string, tone: 'primary' }}
 */
export function accessWarningText(warnings, action) {
  const n = warnings.length;
  return {
    heading: n === 1 ? 'A file is more restricted than this post' : `${n} files are more restricted than this post`,
    body: 'The public site will leave these files out, so the post will show them broken. Raise the post\'s level, or lower the files\' in Media.',
    items: warnings.map((w) => `${w.filename} (${w.access})`),
    confirm: action === 'update' ? 'Update anyway' : 'Publish anyway',
    tone: 'primary',
  };
}

/**
 * The non-blocking notice for item cards that will show nothing (the server's `cardWarnings`
 * after a publish or update): the post is live, but these cards are left empty.
 * @param {Array<{ catalog: string, item: string, title?: string, reason: 'missing'|'draft'|'higher-level' }>} warnings
 * @param {'publish'|'update'} [action]
 * @returns {{ message: string, items: string[] }}
 */
export function cardWarningText(warnings, action = 'publish') {
  const n = warnings.length;
  const why = {
    draft: 'a draft',
    'higher-level': 'more private than this post',
    missing: 'not found',
  };
  const done = action === 'update' ? 'Updated' : 'Published';
  return {
    message: n === 1 ? `${done}, but an item card will not show.` : `${done}, but ${n} item cards will not show.`,
    items: warnings.map((w) => (w.item ? `${w.title || w.item} (${w.catalog}): ${why[w.reason] || w.reason}, its card will not show` : `${w.catalog}: a card with no item chosen \u2014 it will not show`)),
  };
}
