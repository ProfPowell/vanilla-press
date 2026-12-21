/**
 * The post slug and how it follows the title (plan ruling P2): only while
 * the post is not published and the slug hasn't been edited by hand. A page's
 * slug is its address: its last folder follows the title, under the folders
 * it is in; the home page (`index`) never follows.
 *
 * @module editor/slug
 */

import { HOME_SLUG, isValidAddress } from '../../../src/sync/paths.js';

/** The last folder of a slug (the whole slug when it has no `/`). */
const lastSegment = (slug) => String(slug).split('/').pop();

/**
 * The slug a title gives: lowercase ASCII letters and digits joined by '-'.
 * @param {string} title
 * @returns {string}
 */
export function slugify(title) {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Whether the stored slug was set by hand: it is not what the title gives.
 * Computed from the stored meta, so it survives a reload.
 * @param {{ title?: string, slug?: string }} meta
 * @returns {boolean}
 */
export function slugIsHandEdited(meta) {
  if (!meta.slug) return false;
  if (meta.collection === 'pages') return meta.slug === HOME_SLUG || lastSegment(meta.slug) !== slugify(meta.title || '');
  return meta.slug !== slugify(meta.title || '');
}

/**
 * Whether `slug` is the placeholder a new post gets (`untitled` or
 * `untitled-<stamp>`, for a page as its last folder): it follows the first
 * title typed, though it is not what an empty title gives.
 * @param {string} slug
 * @returns {boolean}
 */
export function isPlaceholderSlug(slug) {
  return /^untitled(-[a-z0-9]+)?$/.test(lastSegment(slug || ''));
}

/**
 * The slug after the title changes to `newTitle`. A published post keeps its
 * slug (its live URL), as does a hand-edited one; otherwise the slug follows
 * the title, and an empty title keeps the current slug. A page's last folder
 * follows, under its other folders; the home page, and a title that would
 * give no valid address (`index` under a folder, or as a new home), keep it.
 * @param {{ status?: string, slug?: string, collection?: string }} meta - the meta before the edit
 * @param {string} newTitle
 * @param {{ handEdited: boolean }} options
 * @returns {string}
 */
export function slugAfterTitleEdit(meta, newTitle, { handEdited }) {
  if (meta.status === 'published' || handEdited) return meta.slug;
  const slug = slugify(newTitle);
  if (meta.collection !== 'pages') return slug || meta.slug;
  if (!slug || slug === HOME_SLUG || meta.slug === HOME_SLUG) return meta.slug;
  const folders = String(meta.slug || '').split('/').slice(0, -1);
  const address = [...folders, slug].join('/');
  return isValidAddress(address) ? address : meta.slug;
}
