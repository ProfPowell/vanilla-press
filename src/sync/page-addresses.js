/**
 * Addresses a page may not take: invalid ones, those under a folder the site
 * generates from something else (Cook's own src/ folders, another collection, a program area, a
 * catalog, or the site's own `config/vp.json` `reservedPaths`), and those
 * another page already uses. Applies to the `pages` collection only.
 *
 * @module sync/page-addresses
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectionOutput, isValidAddress, pageAddress, RESERVED_COLLECTIONS } from './paths.js';
import { readSections } from './section-access.js';
import { readPrograms, SLUG } from '../programs/config.js';
import { catalogPageFolder } from '../catalogs/page-folder.js';
import { getCollections } from '../store/content.js';
import { listCatalogs, listItems } from '../store/catalogs.js';

const trimSlashes = (p) => p.replace(/^\/+|\/+$/g, '');

/**
 * The folder prefixes the site reserves by hand: `config/vp.json` key
 * `reservedPaths`, without slashes at the ends; `[]` when absent or invalid.
 * @param {string} siteDir
 * @returns {string[]}
 */
export function readReservedPaths(siteDir) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(siteDir, 'config', 'vp.json'), 'utf8'));
  } catch {
    return [];
  }
  const list = parsed?.reservedPaths;
  if (!Array.isArray(list)) return [];
  return list.filter((p) => typeof p === 'string').map(trimSlashes).filter(Boolean);
}

/** The site's program areas; none when config/programs.json is unreadable. */
function programAreas(siteDir) {
  try {
    return readPrograms(siteDir).areas;
  } catch {
    return [];
  }
}

/**
 * Every reserved prefix with what uses it, first source first, no duplicates.
 * @param {Parameters<typeof reservedPrefixes>[0]} options
 * @returns {Array<{ prefix: string, what: string }>}
 */
export function reservedEntries({ siteDir, collectionsConfig = {}, programs, catalogs = [], collections = [] }) {
  const out = new Map();
  const add = (prefix, what) => {
    const p = typeof prefix === 'string' ? trimSlashes(prefix) : '';
    if (p && !out.has(p)) out.set(p, what);
  };
  for (const name of RESERVED_COLLECTIONS) add(name, `the site's ${name} folder`);
  const names = new Set(['posts', 'notes', ...Object.keys(collectionsConfig || {}), ...collections]);
  names.delete('pages');
  for (const name of names) add(collectionOutput(name, collectionsConfig).path, `the ${name} collection`);
  const areas = programs ? programs.areas || [] : programAreas(siteDir);
  for (const area of areas) {
    if (area && typeof area.path === 'string' && SLUG.test(area.path)) add(area.path, `the program area "${area.title || area.path}"`);
  }
  const sections = catalogs.length ? readSections(siteDir) : [];
  for (const catalog of catalogs) {
    const folder = catalogPageFolder(catalog, sections);
    const what = `the collection "${catalog.title || catalog.slug}"`;
    // In a section the catalog shares the section's folder with its page: only its item folders are taken.
    if (catalog.section) for (const item of catalog.items || []) add(`${folder}/${item.slug}`, what);
    else add(folder, what);
  }
  for (const path of readReservedPaths(siteDir)) add(path, "this site's reserved paths (config/vp.json)");
  return [...out].map(([prefix, what]) => ({ prefix, what }));
}

/**
 * The folder prefixes a page's address may not be at or under, normalized
 * (no slashes at the ends): Cook's own src/ folders (RESERVED_COLLECTIONS), every other collection's output folder (posts and
 * notes always, plus each collection in `collectionsConfig` or `collections`),
 * each program area (from `programs`, else `config/programs.json`), each
 * catalog's page folder (for a catalog in a section, only its items' folders
 * `<section>/<item>`, from `catalog.items`: the section root is the section's page), and
 * `config/vp.json` `reservedPaths`.
 * @param {{ siteDir: string, collectionsConfig?: Object, programs?: { areas?: Array<{ path: string, title?: string }> },
 *   catalogs?: Array<{ slug: string, title?: string, section?: string|null, items?: Array<{ slug: string }> }>,
 *   collections?: string[] }} options
 * @returns {string[]}
 */
export function reservedPrefixes(options) {
  return reservedEntries(options).map((e) => e.prefix);
}

const urlOf = (address) => (address ? `/${address}/` : '/');

/**
 * Why a page can't take `slug` as its address, or null. Checks, in order: a
 * valid address; not at or under a reserved prefix (per segment: `notes`
 * blocks `notes` and `notes/x`, not `notes-archive`); no other pages document
 * (by id) at the same address.
 * @param {string} slug
 * @param {{ reserved?: Array<string|{ prefix: string, what: string }>, docs?: Array<{ id: string, meta: Object }>, selfId?: string }} options
 * @returns {string|null}
 */
export function addressProblem(slug, { reserved = [], docs = [], selfId } = {}) {
  if (!isValidAddress(slug)) {
    return `"${slug}" isn't a valid address: use lowercase letters, digits, dots, hyphens and underscores, with / between folders.`;
  }
  const address = pageAddress(slug);
  if (address) {
    for (const entry of reserved) {
      const { prefix, what } = typeof entry === 'string' ? { prefix: entry, what: 'another part of the site' } : entry;
      if (address === prefix || address.startsWith(`${prefix}/`)) {
        return `"/${prefix}/" is used by ${what}: choose another address.`;
      }
    }
  }
  const taken = docs.some((d) => d.id !== selfId && d.meta?.collection === 'pages' && d.meta.slug === slug);
  return taken ? `Another page already uses ${urlOf(address)}.` : null;
}

/**
 * addressProblem for a pages document in a site, against the store's other
 * documents, collections and catalogs; null for any other collection.
 * @param {string} siteDir
 * @param {import('better-sqlite3').Database} db
 * @param {{ id: string, meta: Object }} doc
 * @param {Object} [collectionsConfig]
 * @returns {string|null}
 */
export function pageAddressProblem(siteDir, db, doc, collectionsConfig = {}) {
  if (doc.meta?.collection !== 'pages') return null;
  const reserved = reservedEntries({
    siteDir, collectionsConfig, collections: getCollections(db),
    catalogs: listCatalogs(db).map((c) => (c.section ? { ...c, items: listItems(db, c.id) } : c)),
  });
  const docs = db.prepare("SELECT id, slug FROM documents WHERE collection = 'pages'").all()
    .map((r) => ({ id: r.id, meta: { collection: 'pages', slug: r.slug } }));
  return addressProblem(doc.meta.slug, { reserved, docs, selfId: doc.id });
}

/**
 * The address an item of a catalog in a section would take (`<section folder>/<slug>`)
 * when a page already has it: the reason to refuse it, or null. Catalogs outside a
 * section live under `collections/<slug>/`, where pages may not go.
 * @param {string|null} siteDir
 * @param {import('better-sqlite3').Database} db
 * @param {{ slug: string, section?: string|null }} catalog
 * @param {string} slug - The item's slug
 * @returns {string|null}
 */
export function itemAddressProblem(siteDir, db, catalog, slug) {
  const address = itemAddress(siteDir, catalog, slug);
  if (!address) return null;
  const row = db.prepare("SELECT id FROM documents WHERE collection = 'pages' AND slug = ?").get(address);
  return row ? `A page already uses /${address}/: choose another address.` : null;
}

/** `<section folder>/<slug>` for a catalog in a section, else null. */
function itemAddress(siteDir, catalog, slug) {
  return catalog.section ? `${catalogPageFolder(catalog, readSections(siteDir))}/${slug}` : null;
}

/**
 * The item slugs pages already use in a catalog's section folder (none outside a section).
 * @param {string|null} siteDir
 * @param {import('better-sqlite3').Database} db
 * @param {{ slug: string, section?: string|null }} catalog
 * @returns {Set<string>}
 */
export function pageTakenItemSlugs(siteDir, db, catalog) {
  const folder = itemAddress(siteDir, catalog, '');
  if (!folder) return new Set();
  return new Set(db.prepare("SELECT slug FROM documents WHERE collection = 'pages'").all()
    .map((r) => r.slug).filter((s) => s.startsWith(folder) && !s.slice(folder.length).includes('/'))
    .map((s) => s.slice(folder.length)));
}
