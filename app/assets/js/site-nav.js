/**
 * The site page's rail: which sections exist and how they are addressed.
 * Pure, no DOM: tested in Node.
 *
 * @module app/site-nav
 */

/** Sections that work today, in rail order. */
export const SECTIONS = ['posts', 'pages', 'media', 'examples', 'programs', 'components', 'theme', 'layouts', 'social', 'collections'];

/** Sections shown disabled under "Coming later". */
export const LATER = ['Analytics'];

/**
 * The section named by `?section=`; else the one that lists `?collection=`
 * (pages have their own, every other collection is under Posts); else the
 * last list used on this site (`stored`, if it is a section); else `pages`.
 * @param {string} search - e.g. `location.search`
 * @param {string|null} [stored] - the last section used on this site
 * @returns {string}
 */
export function sectionFromSearch(search, stored) {
  const params = new URLSearchParams(search || '');
  const section = params.get('section');
  if (SECTIONS.includes(section)) return section;
  const collection = params.get('collection');
  if (collection) return collection === 'pages' ? 'pages' : 'posts';
  return SECTIONS.includes(stored) ? stored : 'pages';
}

/**
 * The collection named by `?collection=`, or null.
 * @param {string} search
 * @returns {string|null}
 */
export function collectionFromSearch(search) {
  return new URLSearchParams(search || '').get('collection') || null;
}

/**
 * The address of a section of a site. Posts is the default, so it has no `section`.
 * @param {string} siteId
 * @param {string} section
 * @returns {string}
 */
export function sectionHref(siteId, section) {
  const base = `site.html?site=${encodeURIComponent(siteId)}`;
  return section === 'posts' ? base : `${base}&section=${section}`;
}
