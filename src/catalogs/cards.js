// Item cards in posts: `<item-card catalog item>` blocks, and what to warn about at publish.

import { getCatalogBySlug, listItems } from '../store/catalogs.js';
import { effectiveLevel } from './model.js';
import { accessRank, higherAccess } from '../access/levels.js';
import { sectionAccess } from '../sync/section-access.js';
import { allBlockLists } from '../schema/blocks.js';

/** The `{ catalog, item }` of every item card in a document's blocks (nested ones too), in order; a card with a catalog but no item has item ''. */
export function itemCardRefs(doc) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.type === 'component' && node.tag === 'item-card') {
      const { catalog, item } = node.attrs || {};
      if (typeof catalog === 'string' && typeof item === 'string') out.push({ catalog, item });
      else if (typeof catalog === 'string' && catalog && item == null) out.push({ catalog, item: '' }); // half-filled: no item chosen
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
  };
  walk(Array.isArray(doc) ? doc : allBlockLists(doc));
  return out;
}

/**
 * Cards whose item will not show on the post: gone, still a draft, or above the post's level.
 * @param {import('better-sqlite3').Database} db
 * @param {Object[]|{ blocks?: Object[], regions?: Object }} blocks - the blocks (or the document)
 * @param {string} postLevel
 * @param {string|null} [siteDir] - to read the level of the section a catalog lives in (its own, or Collections)
 * @returns {Array<{ catalog: string, item: string, reason: 'missing'|'draft'|'higher-level', title?: string }>} title: the item's, when it was found
 */
export function itemCardWarnings(db, blocks, postLevel, siteDir = null) {
  const out = [];
  const seen = new Set();
  const catalogs = new Map();
  for (const { catalog, item } of itemCardRefs(blocks)) {
    const key = `${catalog}\0${item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!catalogs.has(catalog)) {
      const cat = getCatalogBySlug(db, catalog);
      catalogs.set(catalog, cat ? { cat, items: listItems(db, cat.id) } : null);
    }
    const entry = catalogs.get(catalog);
    const found = entry?.items.find((i) => i.slug === item);
    let reason = null;
    if (!found) reason = 'missing';
    else if (found.status !== 'published') reason = 'draft';
    else if (accessRank(higherAccess(effectiveLevel(entry.cat, found), sectionAccess(siteDir, entry.cat.section || 'collections'))) > accessRank(postLevel)) reason = 'higher-level';
    if (reason) out.push(found ? { catalog, item, reason, title: found.title } : { catalog, item, reason });
  }
  return out;
}
