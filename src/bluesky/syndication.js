/**
 * The site's syndication file: which Bluesky posts belong to which page.
 * Shape: { "bluesky": [ { "uri", "page", "part" } ] }, sorted by page then part,
 * two-space JSON with a trailing newline. Other keys in the file are kept.
 *
 * @module bluesky/syndication
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../sync/atomic-write.js';

export const SYNDICATION_PATH = 'data/syndication.json';

/** @typedef {{ uri: string, page: string, part: number }} Entry */

function readFile(siteDir) {
  let raw;
  try { raw = readFileSync(join(siteDir, SYNDICATION_PATH), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { raw: null, data: {} };
    throw e;
  }
  const data = JSON.parse(raw);
  return { raw, data: data && typeof data === 'object' && !Array.isArray(data) ? data : {} };
}

/**
 * @param {string} siteDir
 * @returns {Entry[]} the Bluesky entries ([] when there is no file)
 */
export function readSyndication(siteDir) {
  const { data } = readFile(siteDir);
  return Array.isArray(data.bluesky) ? data.bluesky : [];
}

const byPagePart = (a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.part - b.part || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));

/**
 * Write the Bluesky entries, sorted and formatted.
 * @param {string} siteDir
 * @param {Entry[]} entries
 * @returns {boolean} true when the file changed
 */
export function writeSyndication(siteDir, entries) {
  const { raw, data } = readFile(siteDir);
  const bluesky = entries.map((e) => ({ uri: e.uri, page: e.page, part: e.part })).sort(byPagePart);
  const text = `${JSON.stringify({ ...data, bluesky }, null, 2)}\n`;
  if (text === raw) return false;
  writeFileAtomic(join(siteDir, SYNDICATION_PATH), text);
  return true;
}

/**
 * Entries for every post of a share that has a uri, reserved or sent: a long
 * post's reserved uris go into the publish commit before sending, so the
 * deploy's notes sync skips them. An unused uri on the list is harmless.
 * `part` is the post's 1-based position in the share.
 * @param {{ posts: Array<{ uri: string|null, cid: string|null }> }} share
 * @param {string} page e.g. "/notes/n-20261219-120000/"
 * @returns {Entry[]}
 */
export function entriesFor(share, page) {
  return share.posts
    .map((p, i) => ({ p, part: i + 1 }))
    .filter(({ p }) => p.uri)
    .map(({ p, part }) => ({ uri: p.uri, page, part }));
}

/**
 * The entries the file should hold, given every share VP keeps. Entries whose
 * uri no share holds were written by someone else and are kept as they are.
 * A share's post is listed when it exists on Bluesky (it has a cid, and the
 * share is not deleted), or, for a link card or thread, when it is reserved for
 * a page that is published (the share reserved, failed or sent): those go out
 * after the deploy, so their uris must be there first. A short post is listed
 * once sent. Dropped, deleted and unpublished shares' unsent posts leave the file.
 * @param {Entry[]} current
 * @param {Array<{ docId: string, status: string, posts: Array<{ uri: string|null, cid: string|null }> }>} shares
 * @param {(docId: string) => { page: string, published: boolean }|null} pageOf
 * @returns {Entry[]}
 */
export function rebuildEntries(current, shares, pageOf) {
  const managed = new Set(shares.flatMap((s) => s.posts.map((p) => p.uri).filter(Boolean)));
  const out = current.filter((e) => !managed.has(e.uri));
  const pageWas = new Map(current.map((e) => [e.uri, e.page]));
  const LIVE = new Set(['reserved', 'failed', 'sent']);
  for (const s of shares) {
    if (s.status === 'deleted') continue;
    const doc = pageOf(s.docId);
    s.posts.forEach((p, i) => {
      if (!p.uri) return;
      if (!p.cid && !(s.kind !== 'short' && doc && doc.published && LIVE.has(s.status))) return;
      const page = (doc && doc.page) || pageWas.get(p.uri);
      if (page) out.push({ uri: p.uri, page, part: i + 1 });
    });
  }
  return out;
}
