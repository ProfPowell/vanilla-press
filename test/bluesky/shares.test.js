import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createShare, getShare, sharesForDoc, pendingShares, updateShare, disarmAll } from '../../src/bluesky/shares.js';

const DID = 'did:plc:testdid1234567890abcdef';
const post = (text) => ({ text, images: [], card: null });

function freshDb() {
  const db = new Database(':memory:');
  migrate(db);
  return db;
}

describe('bluesky shares', () => {
  it('createShare reserves a record key and uri per post', () => {
    const db = freshDb();
    const share = createShare(db, { docId: 'doc1', kind: 'thread', posts: [post('a'), post('b'), post('c')], did: DID, armed: true });
    assert.equal(share.posts.length, 3);
    const rkeys = share.posts.map((p) => p.rkey);
    assert.equal(new Set(rkeys).size, 3);
    for (const p of share.posts) {
      assert.match(p.rkey, /^[2-7a-z]{13}$/);
      assert.equal(p.uri, `at://${DID}/app.bsky.feed.post/${p.rkey}`);
      assert.equal(p.cid, null);
    }
    assert.deepEqual(share.posts.map((p) => p.text), ['a', 'b', 'c']);
    assert.equal(share.status, 'reserved');
    assert.equal(share.armed, true);
    assert.equal(share.docId, 'doc1');
    assert.equal(share.kind, 'thread');
    assert.deepEqual(getShare(db, share.id), share);
    db.close();
  });

  it('finds shares by document and pending shares', () => {
    const db = freshDb();
    const a = createShare(db, { docId: 'doc1', kind: 'short', posts: [post('a')], did: DID, armed: false });
    const b = createShare(db, { docId: 'doc1', kind: 'card', posts: [post('b')], did: DID, armed: false });
    const c = createShare(db, { docId: 'doc2', kind: 'short', posts: [post('c')], did: DID, armed: false });
    updateShare(db, b.id, { status: 'sent', sentAt: '2026-12-19T00:00:00.000Z' });
    updateShare(db, c.id, { status: 'failed', error: 'Bluesky took too long' });
    assert.deepEqual(sharesForDoc(db, 'doc1').map((s) => s.id).sort(), [a.id, b.id].sort());
    assert.deepEqual(pendingShares(db).map((s) => s.id).sort(), [a.id, c.id].sort());
    const got = getShare(db, c.id);
    assert.equal(got.error, 'Bluesky took too long');
    assert.equal(getShare(db, b.id).sentAt, '2026-12-19T00:00:00.000Z');
    assert.equal(getShare(db, 'nope'), null);
    // A sent share whose article record is missing is pending too (Retry).
    updateShare(db, b.id, { docStatus: 'failed', error: 'Article record not linked yet' });
    assert.deepEqual(pendingShares(db).map((s) => s.id).sort(), [a.id, b.id, c.id].sort());
    db.close();
  });

  it('updateShare stores posts and disarmAll disarms every share', () => {
    const db = freshDb();
    const s = createShare(db, { docId: 'd', kind: 'short', posts: [post('a')], did: DID, armed: true });
    const posts = s.posts.map((p) => ({ ...p, cid: 'bafyx' }));
    const u = updateShare(db, s.id, { posts });
    assert.equal(u.posts[0].cid, 'bafyx');
    createShare(db, { docId: 'e', kind: 'short', posts: [post('b')], did: DID, armed: true });
    disarmAll(db);
    assert.ok(sharesForDoc(db, 'd').every((x) => x.armed === false));
    assert.ok(sharesForDoc(db, 'e').every((x) => x.armed === false));
    db.close();
  });

  it('an existing database gains the shares table', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE media (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL, alt TEXT, created TEXT NOT NULL)');
    migrate(db);
    const cols = db.prepare('PRAGMA table_info(bluesky_shares)').all().map((c) => c.name);
    assert.deepEqual(cols, ['id', 'doc_id', 'kind', 'status', 'posts', 'armed', 'error', 'created', 'updated', 'sent_at', 'edited_at', 'doc_rkey', 'doc_status']);
    db.close();
  });

  it('a card share reserves a document key', () => {
    const db = freshDb();
    for (const kind of ['card', 'thread']) {
      const share = createShare(db, { docId: 'doc1', kind, posts: [post('a')], did: DID });
      assert.match(share.docRkey, /^[2-7a-z]{13}$/);
      assert.equal(share.docStatus, 'reserved');
      const u = updateShare(db, share.id, { docStatus: 'written', docRkey: 'abc' });
      assert.equal(u.docStatus, 'written');
      assert.equal(u.docRkey, 'abc');
    }
    db.close();
  });

  it('a short share reserves none', () => {
    const db = freshDb();
    const share = createShare(db, { docId: 'doc1', kind: 'short', posts: [post('a')], did: DID });
    assert.equal(share.docRkey, null);
    assert.equal(share.docStatus, 'none');
    db.close();
  });

  it('migrate adds doc columns to an old database', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE bluesky_shares (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, posts TEXT NOT NULL,
      armed INTEGER NOT NULL DEFAULT 0, error TEXT, created TEXT NOT NULL, updated TEXT NOT NULL, sent_at TEXT, edited_at TEXT)`);
    db.prepare("INSERT INTO bluesky_shares VALUES ('s1','d','card','sent','[]',0,NULL,'t','t',NULL,NULL)").run();
    migrate(db);
    migrate(db);
    const share = getShare(db, 's1');
    assert.equal(share.docRkey, null);
    assert.equal(share.docStatus, 'none');
    db.close();
  });
});
