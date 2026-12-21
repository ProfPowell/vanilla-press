/**
 * Pure helpers for the Pages section (no DOM).
 * @module pages-view
 */
import { HOME_SLUG, pageAddress, postUrlPath } from '../../../src/sync/paths.js';
import { slugify } from '../../../editor/assets/js/slug.js';

const isPage = (d) => d.meta?.collection === 'pages';
const parts = (address) => (address ? address.split('/') : []);

/** Compare two addresses segment by segment: home first, a parent before its children. */
function compareAddress(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = x[i].localeCompare(y[i]);
    if (c) return c;
  }
  return x.length - y.length;
}

/**
 * The pages as a tree to list: one row per page, plus a folder row (`doc: null`)
 * for each address with pages under it but no page of its own. Home (address '')
 * comes first; a parent comes before its children.
 * @param {Array<object>} docs
 * @returns {Array<{ address: string, depth: number, doc: object|null }>}
 */
export function pageTree(docs) {
  const rows = new Map();
  for (const doc of (docs || []).filter(isPage)) {
    const address = pageAddress(doc.meta.slug || HOME_SLUG);
    rows.set(address, { address, depth: Math.max(0, parts(address).length - 1), doc });
  }
  for (const address of [...rows.keys()]) {
    const segs = parts(address);
    for (let n = 1; n < segs.length; n++) {
      const folder = segs.slice(0, n).join('/');
      if (!rows.has(folder)) rows.set(folder, { address: folder, depth: n - 1, doc: null });
    }
  }
  return [...rows.values()].sort((a, b) => compareAddress(a.address, b.address));
}

/**
 * What one page row shows.
 * @param {object} doc
 */
export function pageRowModel(doc) {
  const meta = doc.meta || {};
  return {
    title: String(meta.title || '').trim() || 'Untitled',
    url: postUrlPath(doc),
    layout: meta.layout || 'page',
    statusText: meta.status === 'published' ? 'Published' : 'Draft',
  };
}

/**
 * The address a new page's title suggests, under `folder` ('' is top level).
 * @param {string} title
 * @param {string} folder
 */
export function suggestAddress(title, folder) {
  const slug = slugify(title);
  if (!folder) return slug;
  return slug ? `${folder}/${slug}` : `${folder}/`;
}
