/**
 * Bluesky shares: what VP plans to post (or has posted) for a document. Each
 * post gets its record key, and so its uri, when the share is made, so sending
 * again can never post twice.
 *
 * @module bluesky/shares
 */

import { randomUUID } from 'node:crypto';
import { newTid } from './tid.js';

/**
 * @typedef {{ text: string, images: Array<{ src: string, alt: string }>, card: { uri: string, title: string, description: string, image: string|null }|null }} PlannedPost
 * @typedef {PlannedPost & { rkey: string, uri: string|null, cid: string|null }} SharePost
 * @typedef {{
 *   id: string, docId: string, kind: 'short'|'card'|'thread',
 *   status: 'reserved'|'sent'|'failed'|'dropped'|'deleted',
 *   posts: SharePost[], armed: boolean, error: string|null,
 *   docRkey: string|null, docStatus: 'none'|'reserved'|'written'|'linked'|'failed'|'deleted',
 *   created: string, updated: string, sentAt: string|null, editedAt: string|null
 * }} Share
 */

export const POST_COLLECTION = 'app.bsky.feed.post';

/** @returns {Share|null} */
function fromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    docId: row.doc_id,
    kind: row.kind,
    status: row.status,
    posts: JSON.parse(row.posts),
    armed: row.armed === 1,
    error: row.error,
    created: row.created,
    updated: row.updated,
    sentAt: row.sent_at,
    editedAt: row.edited_at,
    docRkey: row.doc_rkey ?? null,
    docStatus: row.doc_status || 'none',
  };
}

/**
 * Make a share, reserving a record key and uri for each post. A card or thread
 * also reserves a key for its standard.site document record.
 * @param {import('better-sqlite3').Database} db
 * @param {{ docId: string, kind: 'short'|'card'|'thread', posts: PlannedPost[], did: string, armed?: boolean }} opts
 * @returns {Share}
 */
export function createShare(db, { docId, kind, posts, did, armed = false }) {
  const id = randomUUID();
  const now = new Date().toISOString();
  const reserved = posts.map((p) => {
    const rkey = newTid();
    return { ...p, rkey, uri: `at://${did}/${POST_COLLECTION}/${rkey}`, cid: null };
  });
  const long = kind === 'card' || kind === 'thread';
  db.prepare(`INSERT INTO bluesky_shares (id, doc_id, kind, status, posts, armed, error, created, updated, sent_at, edited_at, doc_rkey, doc_status)
    VALUES (?, ?, ?, 'reserved', ?, ?, NULL, ?, ?, NULL, NULL, ?, ?)`)
    .run(id, docId, kind, JSON.stringify(reserved), armed ? 1 : 0, now, now, long ? newTid() : null, long ? 'reserved' : 'none');
  return getShare(db, id);
}

/** @returns {Share|null} */
export function getShare(db, id) {
  return fromRow(db.prepare('SELECT * FROM bluesky_shares WHERE id = ?').get(id));
}

/** Every share for a document, oldest first. @returns {Share[]} */
export function sharesForDoc(db, docId) {
  return db.prepare('SELECT * FROM bluesky_shares WHERE doc_id = ? ORDER BY created, rowid').all(docId).map(fromRow);
}

/** Every share, oldest first. @returns {Share[]} */
export function allShares(db) {
  return db.prepare('SELECT * FROM bluesky_shares ORDER BY created, rowid').all().map(fromRow);
}

/**
 * Shares not sent yet (reserved or failed), and sent ones whose article record
 * is missing (document status `failed`). @returns {Share[]}
 */
export function pendingShares(db) {
  return db.prepare(`SELECT * FROM bluesky_shares
    WHERE status IN ('reserved', 'failed') OR (status = 'sent' AND doc_status = 'failed')
    ORDER BY created, rowid`).all().map(fromRow);
}

const COLUMNS = { status: 'status', posts: 'posts', armed: 'armed', error: 'error', sentAt: 'sent_at', editedAt: 'edited_at', docRkey: 'doc_rkey', docStatus: 'doc_status' };

/**
 * Change a share. `updated` is set to now unless the patch gives it.
 * @param {import('better-sqlite3').Database} db
 * @param {string} id
 * @param {Partial<Pick<Share, 'status'|'posts'|'armed'|'error'|'sentAt'|'editedAt'|'docRkey'|'docStatus'|'updated'>>} patch
 * @returns {Share|null}
 */
export function updateShare(db, id, patch) {
  const sets = [];
  const values = [];
  for (const [key, col] of Object.entries(COLUMNS)) {
    if (!(key in patch)) continue;
    let v = patch[key];
    if (key === 'posts') v = JSON.stringify(v);
    else if (key === 'armed') v = v ? 1 : 0;
    sets.push(`${col} = ?`);
    values.push(v ?? null);
  }
  sets.push('updated = ?');
  values.push(patch.updated || new Date().toISOString());
  db.prepare(`UPDATE bluesky_shares SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  return getShare(db, id);
}

/** Disarm every share (called at server start: nothing pending is sent by itself after a restart). */
export function disarmAll(db) {
  db.prepare('UPDATE bluesky_shares SET armed = 0 WHERE armed != 0').run();
}
