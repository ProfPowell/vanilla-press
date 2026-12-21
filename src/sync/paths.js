/**
 * Output paths for synced documents (pure, no filesystem access).
 *
 * @module sync/paths
 */

/**
 * Resolve where a collection's HTML pages go and which layout they use.
 * Defaults: `{ path: c, layout: 'post' }`; `pages` is `{ path: '', layout: 'page' }`.
 * @param {string} collection
 * @param {Object<string, {path?: string, layout?: string}>} [collectionsConfig]
 * @returns {{ path: string, layout: string }}
 */
export function collectionOutput(collection, collectionsConfig = {}) {
  const isPages = collection === 'pages';
  const defaults = { path: isPages ? '' : collection, layout: isPages ? 'page' : collection === 'notes' ? 'note' : 'post' };
  const override = (collectionsConfig && collectionsConfig[collection]) || {};
  return {
    path: typeof override.path === 'string' ? override.path : defaults.path,
    layout: typeof override.layout === 'string' && override.layout ? override.layout : defaults.layout,
  };
}

/** Slug of a site's home page; its address is the empty string. */
export const HOME_SLUG = 'index';

const ADDRESS_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;
const MAX_SEGMENT = 80;
const MAX_SEGMENTS = 8;

/**
 * True when `slug` is a valid page address: `index` (home) or 1-8 segments
 * joined by `/`, each matching `[a-z0-9][a-z0-9._-]*`, at most 80 chars, no
 * `--`. `index` is only valid as the whole slug.
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isValidAddress(slug) {
  if (typeof slug !== 'string' || slug === '') return false;
  if (slug === HOME_SLUG) return true;
  const segments = slug.split('/');
  if (segments.length > MAX_SEGMENTS) return false;
  return segments.every((seg) =>
    seg.length <= MAX_SEGMENT && ADDRESS_SEGMENT.test(seg) && !seg.includes('--') && seg !== HOME_SLUG);
}

/**
 * Folders of Cook's own in src/ (and VP's catalogs): no collection may be named one,
 * and no page may be at or under one.
 */
export const RESERVED_COLLECTIONS = new Set(['layouts', 'includes', 'components', 'media', 'assets', 'catalogs']);

/**
 * The address a page slug is served at, without slashes at the ends:
 * `index` gives `''`.
 * @param {string} slug
 * @returns {string}
 */
export function pageAddress(slug) {
  return slug === HOME_SLUG ? '' : slug;
}

/**
 * Site-relative output paths for a document.
 * `html` is null unless the document is published. Pages live at their
 * address (`src/<address>/index.html`, home `src/index.html`) and their JSON
 * name writes `/` as `--`.
 * @param {{ meta: { slug: string, collection: string, status: string } }} doc
 * @param {Object} [collectionsConfig]
 * @returns {{ json: string, html: string|null }}
 */
export function outputPaths(doc, collectionsConfig) {
  const { slug, collection, status } = doc.meta;
  if (collection === 'pages') {
    const address = pageAddress(slug);
    return {
      json: `content/pages/${slug.replaceAll('/', '--')}.json`,
      html: status === 'published' ? `src/${address ? address + '/' : ''}index.html` : null,
    };
  }
  const { path } = collectionOutput(collection, collectionsConfig);
  const dir = path.replace(/^\/+|\/+$/g, '');
  return {
    json: `content/${collection}/${slug}.json`,
    html: status === 'published' ? `src/${dir ? dir + '/' : ''}${slug}.html` : null,
  };
}

/**
 * Site-relative URL of a document's page, e.g. `/posts/hello/`; a page is at
 * its address (`/a/b/`, home `/`). Shared with the editor (served from /src/).
 * @param {{ meta: { slug: string, collection: string } }} doc
 * @param {Object} [collectionsConfig]
 * @returns {string}
 */
export function postUrlPath(doc, collectionsConfig) {
  const { slug, collection } = doc.meta;
  if (collection === 'pages') {
    const address = pageAddress(slug);
    return address ? `/${address}/` : '/';
  }
  const dir = collectionOutput(collection, collectionsConfig).path.replace(/^\/+|\/+$/g, '');
  return `/${dir ? dir + '/' : ''}${slug}/`;
}

/**
 * Slug for a short post: `n-YYYYMMDD-HHMMSS` in UTC. Never a 4-digit year, so
 * it cannot clash with the `/notes/<year>/` pages. Browser-safe (shared with the editor).
 * @param {Date} now
 * @returns {string}
 */
export function newShortPostSlug(now) {
  const iso = now.toISOString(); // 2026-12-19T18:30:05.000Z
  return `n-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}
