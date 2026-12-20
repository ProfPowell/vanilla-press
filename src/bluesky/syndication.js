/**
 * The site's syndication file: which Bluesky posts belong to which page.
 * Shape: { "bluesky": [ { "uri", "page", "part" } ],
 * "standard": { "publication", "documents": [ { "page", "uri" } ] } }, sorted by page then part,
 * two-space JSON with a trailing newline. Other keys in the file are kept.
 *
 * @module bluesky/syndication
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../sync/atomic-write.js';
import { newTid } from './tid.js';
import { PUBLICATION_COLLECTION, DOCUMENT_COLLECTION } from './standard.js';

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

const LIVE = new Set(['reserved', 'failed', 'sent']);
const byPageUri = (a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0);
const byPagePart = (a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.part - b.part || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));

/**
 * Write the Bluesky entries, sorted and formatted.
 * @param {string} siteDir
 * @param {Entry[]} entries
 * @param {{ publication?: string|null, documents: Array<{ page: string, uri: string }> }} [standard]
 *   written as the `standard` key, but only when it lists a document or the file
 *   already has a publication; a publication in the file is never removed or changed
 * @returns {boolean} true when the file changed
 */
export function writeSyndication(siteDir, entries, standard) {
  const { raw, data } = readFile(siteDir);
  const bluesky = entries.map((e) => ({ uri: e.uri, page: e.page, part: e.part })).sort(byPagePart);
  const out = { ...data, bluesky };
  if (standard) {
    const documents = standard.documents.map((d) => ({ page: d.page, uri: d.uri })).sort(byPageUri);
    const publication = (data.standard && data.standard.publication) || standard.publication || null;
    if (documents.length || publication) out.standard = { ...(publication ? { publication } : {}), documents };
  }
  const text = `${JSON.stringify(out, null, 2)}\n`;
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

/**
 * The standard.site part of the file.
 * @param {string} siteDir
 * @returns {{ publication: string|null, documents: Array<{ page: string, uri: string }> }}
 */
export function readStandard(siteDir) {
  const { data } = readFile(siteDir);
  const s = data.standard && typeof data.standard === 'object' ? data.standard : {};
  return {
    publication: typeof s.publication === 'string' && s.publication ? s.publication : null,
    documents: Array.isArray(s.documents) ? s.documents : [],
  };
}

/**
 * The publication's at:// uri: the one in the file, else a new one (not written here).
 * @param {string} siteDir
 * @param {string} did
 * @returns {string}
 */
export function publicationUriFor(siteDir, did) {
  return readStandard(siteDir).publication || `at://${did}/${PUBLICATION_COLLECTION}/${newTid()}`;
}

/**
 * The account a share lives in: the did in its post uris (its document record
 * is in the same repo as its posts).
 * @param {{ posts?: Array<{ uri: string|null }> }} share
 * @returns {string|null}
 */
export function shareDid(share) {
  for (const p of share.posts || []) {
    const m = p.uri && /^at:\/\/([^/]+)\//.exec(p.uri);
    if (m) return m[1];
  }
  return null;
}

/**
 * The shares whose document is listed, in order, with the document's uri.
 * Same rules as rebuildEntries: a card or thread share with a reserved document
 * key (document status not none or deleted) is listed while its share is
 * reserved, failed or sent and its page is published. `did` is used only for a
 * share whose posts carry none.
 * @returns {Array<{ share: object, page: string, uri: string }>}
 */
export function listedDocuments(shares, pageOf, did = null) {
  const out = [];
  for (const share of shares) {
    if (!share.docRkey || share.docStatus === 'none' || share.docStatus === 'deleted') continue;
    if (share.kind !== 'card' && share.kind !== 'thread') continue;
    if (!LIVE.has(share.status)) continue;
    const d = shareDid(share) || did;
    const doc = pageOf(share.docId);
    if (d && doc && doc.published) out.push({ share, page: doc.page, uri: `at://${d}/${DOCUMENT_COLLECTION}/${share.docRkey}` });
  }
  return out;
}

/**
 * The documents the file should hold, given every share VP keeps. A share that
 * no longer qualifies loses its entry. Entries no share manages are kept.
 * @param {Array<{ page: string, uri: string }>} current
 * @param {Array<object>} shares
 * @param {(docId: string) => { page: string, published: boolean }|null} pageOf
 * @param {string|null} [did] fallback for a share whose posts carry no uri
 * @returns {Array<{ page: string, uri: string }>}
 */
export function rebuildDocuments(current, shares, pageOf, did = null) {
  const managed = new Set();
  for (const s of shares) {
    const d = shareDid(s) || did;
    if (s.docRkey && d) managed.add(`at://${d}/${DOCUMENT_COLLECTION}/${s.docRkey}`);
  }
  return [
    ...current.filter((d) => !managed.has(d.uri)),
    ...listedDocuments(shares, pageOf, did).map(({ page, uri }) => ({ page, uri })),
  ];
}
