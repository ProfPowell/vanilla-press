/**
 * The Bluesky part of Publish, Update and Unpublish: send a short post before
 * the commit, reserve a link card or thread for the runner, edit a just-sent
 * short post (beta), delete a document's posts on Unpublish, keep a shared
 * post's standard.site article record current (refreshArticle) and remove the
 * records of posts that are gone or no longer public (sweepDocuments), and keep
 * `data/syndication.json` in step with the shares.
 *
 * @module app/publish-bluesky
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getDocument } from '../store/content.js';
import { postUrlPath } from '../sync/paths.js';
import { documentAccess } from '../sync/section-access.js';
import { shortPostPlan, linkCardPlan, articleThreadPlan } from '../bluesky/compose.js';
import {
  createShare, getShare, updateShare, allShares, POST_COLLECTION,
} from '../bluesky/shares.js';
import { sendShare, sendInFlight, facetsFor, embedFor, writeArticle } from '../bluesky/sender.js';
import { DOCUMENT_COLLECTION } from '../bluesky/standard.js';
import { fitForBluesky } from '../bluesky/images.js';
import { newTid } from '../bluesky/tid.js';
import { blueskyMessage } from '../bluesky/account.js';
import {
  SYNDICATION_PATH, readSyndication, writeSyndication, rebuildEntries,
  readStandard, publicationUriFor, rebuildDocuments, listedDocuments, shareDid,
} from '../bluesky/syndication.js';

export const SHARE_KINDS = new Set(['none', 'short', 'card', 'thread']);
export const ONLY_PUBLIC = 'Only public posts can go to Bluesky.';
const EDIT_WINDOW_MS = 5 * 60_000;
const ACTIVE = new Set(['reserved', 'failed', 'sent']);

/** Bluesky didn't take the post: nothing was committed (409 `{ error: 'bluesky', message, shareId }`). */
export class BlueskySendError extends Error {
  constructor(message, shareId = null) {
    super(message || 'Bluesky did not take the post.');
    this.name = 'BlueskySendError';
    this.shareId = shareId;
  }
}

/** The newest share of the document of one of `kinds` that is reserved, failed or sent. */
export function activeShare(shares, kinds) {
  return [...shares].reverse().find((s) => kinds.includes(s.kind) && ACTIVE.has(s.status)) || null;
}

/** A share nothing of which was sent takes the new plan's posts, keeping its record keys. */
function refreshPosts(db, share, planned, did) {
  if (share.posts.some((p) => p.cid)) return share;
  const posts = planned.map((p, i) => {
    const old = share.posts[i];
    const rkey = old ? old.rkey : newTid();
    return { ...p, rkey, uri: old ? old.uri : `at://${did}/${POST_COLLECTION}/${rkey}`, cid: null };
  });
  return updateShare(db, share.id, { posts });
}

async function openOrFail(db, bsky, share) {
  try {
    return await bsky.openClient();
  } catch (err) {
    const failed = updateShare(db, share.id, { status: 'failed', armed: false, error: blueskyMessage(err) });
    throw new BlueskySendError(failed.error, failed.id);
  }
}

/**
 * Short post at Publish: send now (or, with `later`, keep it for Not sent yet).
 * A sent one is the edit path instead on an Update; a Publish (after an
 * Unpublish that kept it) leaves it as it is.
 * @returns {Promise<{ share: Object, notEdited?: boolean }>}
 */
export async function shortPostStep({ db, doc, shares, did, later, bsky, kind = 'publish' }) {
  const active = activeShare(shares, ['short']);
  if (active && active.status === 'sent') {
    if (kind !== 'update') return { share: active };
    return { share: active, notEdited: !(await editShortPost({ db, doc, share: active, bsky })) };
  }
  const plan = shortPostPlan(doc);
  let share = active
    ? refreshPosts(db, active, plan.posts, did)
    : createShare(db, { docId: doc.id, kind: 'short', posts: plan.posts, did, armed: !later });
  if (later) return { share: share.armed ? updateShare(db, share.id, { armed: false }) : share };
  share = updateShare(db, share.id, { armed: true });
  const client = await openOrFail(db, bsky, share);
  share = await sendShare({ db, share, client, readMedia: bsky.readMedia });
  share = updateShare(db, share.id, { armed: false });
  if (share.status !== 'sent') throw new BlueskySendError(share.error, share.id);
  return { share };
}

/**
 * Edit a sent short post (beta): only with edits on, once, within five minutes
 * of sending, and when the post still splits into as many parts. Each changed
 * part is replaced with swapRecord, so a post changed elsewhere is left alone.
 * @returns {Promise<boolean>} true when Bluesky matches the post (edited, or nothing changed)
 */
export async function editShortPost({ db, doc, share, bsky, now = Date.now }) {
  if (!bsky.editsEnabled() || share.editedAt || !share.sentAt) return false;
  if (now() - Date.parse(share.sentAt) >= EDIT_WINDOW_MS) return false;
  const plan = shortPostPlan(doc);
  if (plan.posts.length !== share.posts.length) return false;
  const same = (a, b) => a.text === b.text && JSON.stringify(a.images || []) === JSON.stringify(b.images || []);
  const changed = share.posts.map((p, i) => i).filter((i) => !same(share.posts[i], plan.posts[i]));
  if (!changed.length) return true;
  const posts = share.posts.map((p) => ({ ...p }));
  let edited = false;
  try {
    const client = await bsky.openClient();
    for (const i of changed) {
      const next = plan.posts[i];
      const found = await client.getRecord({ collection: POST_COLLECTION, rkey: posts[i].rkey });
      if (!found) return false;
      const record = { ...found.value, text: next.text };
      const facets = await facetsFor(next.text, client);
      if (facets.length) record.facets = facets; else delete record.facets;
      if (JSON.stringify(next.images || []) !== JSON.stringify(posts[i].images || [])) {
        const embed = await embedFor(next, { client, readMedia: bsky.readMedia, fitImage: fitForBluesky });
        if (embed) record.embed = embed; else delete record.embed;
      }
      const made = await client.putRecord({ collection: POST_COLLECTION, rkey: posts[i].rkey, record, swapRecord: posts[i].cid });
      posts[i] = { ...posts[i], text: next.text, images: next.images, cid: made.cid };
      edited = true;
      updateShare(db, share.id, { posts });
    }
    return true;
  } catch {
    return false;
  } finally {
    if (edited) updateShare(db, share.id, { posts, editedAt: new Date(now()).toISOString() });
  }
}

/**
 * Link card or thread at Publish (or a first share on Update): reserve it so its
 * uris go into the commit; the caller hands it to the runner once pushed.
 * A document with a share already gets no second one: a waiting or failed one is armed again.
 * @returns {Promise<{ share: Object|null, arm: boolean }>}
 */
export async function longPostStep({ db, doc, shares, did, kind, text, pageUrl, later, bsky }) {
  const active = activeShare(shares, ['card', 'thread']);
  if (active && active.status === 'sent') return { share: active, arm: false };
  let share = active ? refreshLongShare({ db, share: active, doc, pageUrl, did, text }) : null;
  if (!share) {
    const plan = kind === 'card' ? linkCardPlan(doc, { pageUrl, text: text || '' }) : articleThreadPlan(doc, { pageUrl });
    share = createShare(db, { docId: doc.id, kind, posts: plan.posts, did, armed: false });
  }
  if (later) return { share: share.armed ? updateShare(db, share.id, { armed: false }) : share, arm: false };
  // The account is checked before anything is committed.
  await openOrFail(db, bsky, share);
  return { share: updateShare(db, share.id, { armed: true }), arm: true };
}

/** The card or thread of a document with a share that sent nothing yet, or null. */
export function waitingLongShare(shares) {
  const s = activeShare(shares, ['card', 'thread']);
  return s && s.status !== 'sent' && !s.posts.some((p) => p.cid) ? s : null;
}

/**
 * A card or thread that sent nothing takes the document as it is now (its title,
 * description, text), keeping its record keys; a card keeps the owner's text
 * unless a new one is given.
 */
export function refreshLongShare({ db, share, doc, pageUrl, did, text }) {
  if (share.posts.some((p) => p.cid)) return share;
  const plan = share.kind === 'card'
    ? linkCardPlan(doc, { pageUrl, text: typeof text === 'string' ? text : (share.posts[0] && share.posts[0].text) || '' })
    : articleThreadPlan(doc, { pageUrl });
  return refreshPosts(db, share, plan.posts, did);
}

/**
 * Unpublish: stop any wait; drop shares that sent nothing; with `deleteBluesky`,
 * delete every sent post (status `deleted`).
 * @returns {Promise<{ notDeleted: boolean }>}
 */
export async function unpublishStep({ db, shares, deleteBluesky, bsky }) {
  let client = null;
  let notDeleted = false;
  for (const given of shares) {
    if (bsky && bsky.runner) bsky.runner.cancel(given.id);
    // A send running now finishes first, so what it sends is deleted too.
    const running = sendInFlight(given.id);
    if (running) await running.catch(() => {});
    const s = getShare(db, given.id) || given;
    const sentAny = s.posts.some((p) => p.cid);
    // A dropped share with a sent part (dropped before Drop refused that) still has posts to delete.
    if (s.status === 'deleted' || (s.status === 'dropped' && !sentAny)) continue;
    if (!sentAny) {
      updateShare(db, s.id, { status: 'dropped', armed: false });
      continue;
    }
    if (!deleteBluesky) { if (s.armed) updateShare(db, s.id, { armed: false }); continue; }
    const posts = s.posts.map((p) => ({ ...p }));
    try {
      if (!bsky) throw new Error('Bluesky is not set up.');
      client = client || await bsky.openClient();
      // Replies first, so a thread never shows a missing parent on the way.
      for (let i = posts.length - 1; i >= 0; i -= 1) {
        if (!posts[i].cid) continue;
        await client.deleteRecord({ collection: POST_COLLECTION, rkey: posts[i].rkey });
        posts[i] = { ...posts[i], cid: null };
        updateShare(db, s.id, { posts });
      }
      updateShare(db, s.id, { posts, status: 'deleted', armed: false });
    } catch (err) {
      notDeleted = true;
      updateShare(db, s.id, { posts, armed: false, error: blueskyMessage(err) });
    }
  }
  return { notDeleted };
}

/** Document statuses with a record on Bluesky (or one that may be: a failed write). */
const HAS_RECORD = new Set(['written', 'linked', 'failed']);

/**
 * Update or Re-Publish of a shared post: write its article record from the
 * post as it is now, with `updatedAt`. A record that is there (`written`,
 * `linked`) is put again whole; a sent share whose record is missing
 * (`failed`, or `deleted` while the post was not public) gets it written
 * (writeArticle), so Update also retries it.
 * Anything else is left alone. Never throws: a failure warns, and a record
 * that was there keeps its status (it is there, only not current).
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   share: import('../bluesky/shares.js').Share,
 *   doc: Object,
 *   bsky: { openClient: Function, readMedia?: Function },
 *   deps: { article: import('../bluesky/sender.js').Article|null, readMedia?: Function, fitImage?: Function, now?: () => Date },
 * }} opts - doc: the post as published (a check that it is the share's)
 * @returns {Promise<import('../bluesky/shares.js').Share>}
 */
export async function refreshArticle({ db, share: given, doc, bsky, deps }) {
  const share = getShare(db, given.id) || given;
  const present = share.docStatus === 'written' || share.docStatus === 'linked';
  // Missing: never linked, or deleted while the post was not public (it is public again now).
  const missing = (share.docStatus === 'failed' || share.docStatus === 'deleted') && share.status === 'sent';
  if (!share.docRkey || (!present && !missing) || (doc && doc.id !== share.docId)) return share;
  if (sendInFlight(share.id)) return share; // the send writes the record itself
  let after;
  try {
    if (!deps.article) throw new Error("VP couldn't read the site's details (siteUrl in config/data.js).");
    const client = await bsky.openClient();
    after = await writeArticle({ db, share, client, deps: { readMedia: bsky.readMedia, ...deps, updated: true } });
  } catch (err) {
    after = updateShare(db, share.id, { docStatus: 'failed', error: blueskyMessage(err) });
  }
  if (after.docStatus !== 'failed') return after;
  console.warn(`The article record on Bluesky was not updated: ${after.error}`);
  return present ? updateShare(db, share.id, { docStatus: share.docStatus, error: share.error }) : after;
}

/**
 * Delete the article records nobody should see: a shared post's record whose
 * post is gone or no longer public (its own access or its section's), or whose
 * share was deleted or dropped. A post that is only unpublished keeps its
 * record while its share stands (Unpublish without delete). Deleted records
 * get document status `deleted`, so the syndication file drops them. A share
 * made for another Bluesky account than the one signed in is left (with a
 * warning): its record is not in this account. Never throws: a failure warns
 * and leaves the status, so the next sweep tries again.
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   ws: import('../workspace/workspace.js').Workspace,
 *   bsky: { openClient: Function },
 * }} opts
 * @returns {Promise<{ deleted: number }>}
 */
export async function sweepDocuments({ db, ws, bsky }) {
  const gone = allShares(db).filter((s) => {
    if (!s.docRkey) return false;
    // A dropped or deleted share's record may be there while still "reserved" (a crash after the
    // write, before its status was saved); deleting a record that isn't there is a no-op.
    if (s.status === 'deleted' || s.status === 'dropped') return HAS_RECORD.has(s.docStatus) || s.docStatus === 'reserved';
    if (!HAS_RECORD.has(s.docStatus)) return false;
    const doc = getDocument(db, s.docId);
    return !doc || documentAccess(ws.siteDir, doc.meta) !== 'public';
  });
  let deleted = 0;
  if (!gone.length) return { deleted };
  let client;
  try {
    client = await bsky.openClient();
  } catch (err) {
    console.warn(`Article records on Bluesky were not deleted: ${blueskyMessage(err)}`);
    return { deleted };
  }
  for (const s of gone) {
    const did = shareDid(s);
    if (did && did !== client.did) {
      console.warn(`The article record of a share made for ${did} was not deleted: signed in to Bluesky as ${client.did}.`);
      continue;
    }
    try {
      if (sendInFlight(s.id)) continue; // a send running now: next time
      await client.deleteRecord({ collection: DOCUMENT_COLLECTION, rkey: s.docRkey });
      updateShare(db, s.id, { docStatus: 'deleted' });
      deleted += 1;
    } catch (err) {
      console.warn(`The article record on Bluesky was not deleted: ${blueskyMessage(err)}`);
    }
  }
  return { deleted };
}

/**
 * Rewrite `data/syndication.json` from the shares (rebuildEntries); entries VP
 * didn't write are kept. Writes nothing when VP has no shares, or when there is
 * no file and nothing to list; an unreadable file is left alone.
 * @returns {boolean} true when the file changed
 */
export function recordSyndication(ws, db, collectionsConfig = {}) {
  const shares = allShares(db);
  if (!shares.length) return false;
  let current;
  try {
    current = readSyndication(ws.siteDir);
  } catch (err) {
    console.warn(`Not updating ${SYNDICATION_PATH}: ${err.message}`);
    return false;
  }
  const pageOf = (docId) => {
    const doc = getDocument(db, docId);
    if (!doc) return null;
    const published = doc.meta.status === 'published' && documentAccess(ws.siteDir, doc.meta) === 'public';
    return { page: postUrlPath(doc, collectionsConfig), published };
  };
  const entries = rebuildEntries(current, shares, pageOf);
  if (!entries.length && !existsSync(join(ws.siteDir, SYNDICATION_PATH))) return false;
  const std = readStandard(ws.siteDir);
  const documents = rebuildDocuments(std.documents, shares, pageOf);
  // A new publication goes in the newest listed share's account.
  const newest = listedDocuments(shares, pageOf).pop();
  const publication = documents.length && newest ? publicationUriFor(ws.siteDir, shareDid(newest.share)) : std.publication;
  return writeSyndication(ws.siteDir, entries, { publication, documents });
}
