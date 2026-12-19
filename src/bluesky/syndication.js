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
