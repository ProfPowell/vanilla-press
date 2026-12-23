/**
 * A fingerprint of what was published, so the editor can tell Draft / Live / Live with changes.
 * Covers the document's blocks (and regions) plus the meta fields that change the page;
 * never status, dates or the fingerprint itself.
 *
 * @module app/published-fingerprint
 */

import { createHash } from 'node:crypto';

/** The meta fields that make up what is published. The one list. */
export const FINGERPRINT_META = Object.freeze([
  'title', 'description', 'tags', 'image', 'theme', 'themeScope', 'layout',
  'access', 'section', 'slug', 'author_id', 'collection',
]);

/** JSON with object keys sorted recursively, so key order never matters. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map((v) => stable(v === undefined ? null : v)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** @returns {string} 64-char hex sha256 of the published content of `doc`. */
export function publishedFingerprint(doc) {
  const meta = {};
  for (const key of FINGERPRINT_META) {
    if (doc.meta?.[key] !== undefined) meta[key] = doc.meta[key];
  }
  // A file without `access` is public (a reload from the site adds it): the same page.
  if (meta.access === undefined) meta.access = 'public';
  return createHash('sha256').update(stable({ blocks: doc.blocks, regions: doc.regions, meta })).digest('hex');
}

/** @returns {'draft'|'live'|'live-changed'} A published document with no stored fingerprint is never 'live'. */
export function liveState(doc) {
  if (doc.meta?.status !== 'published') return 'draft';
  const stored = doc.meta.published_fingerprint;
  return stored && stored === publishedFingerprint(doc) ? 'live' : 'live-changed';
}
