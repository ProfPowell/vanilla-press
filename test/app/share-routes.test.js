import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { resolveWorkspace, openWorkspaceDb } from '../../src/workspace/workspace.js';
import { saveDocument, getDocument } from '../../src/store/content.js';
import { syncDocument } from '../../src/sync/to-site.js';
import { getShare, updateShare, createShare } from '../../src/bluesky/shares.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';
import { makeGitSite, fakeClock, git, write } from './git-site-fixture.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const HANDLE = 'me.test';
const DID = 'did:plc:routesdid1234567890abcd';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const NOTE = 'doc_note0001';
const POST = 'doc_post0001';
const SLUG = 'n-20261219-120000';
const DOC_COLLECTION = 'site.standard.document';
const para = (text) => ({ type: 'paragraph', children: [{ type: 'text', value: text }] });
const quiet = { start() {}, stop: async () => {}, stopAll: async () => {} };

let fx, standin, app, siteId, clock, ws;
afterEach(async () => {
  await app?.close();
  app = null;
  siteId = null;
  if (standin) await standin.close();
  standin = null;
  if (fx) rmSync(fx.root, { recursive: true, force: true });
  fx = null;
});

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${app.url}${path}`, opts);
  return { status: res.status, data: await res.json() };
}
const site = (path) => `/api/sites/${siteId}${path}`;
const posts = () => [...standin.records.values()].filter((r) => r.$type === 'app.bsky.feed.post');
const signIns = () => standin.calls.filter((c) => c.path.startsWith('/xrpc/com.atproto.server.createSession')).length;
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 20)); };

/** A site archiving the stand-in's account, with a note and a long post as drafts; returns the env. */
async function makeSite() {
  fx = makeGitSite();
  write(fx.site, 'config/social.json', JSON.stringify({ accounts: [{ service: 'bluesky', handle: HANDLE, did: DID, archive: true }] }));
  ws = resolveWorkspace({ site: fx.site, env: {}, repoRoot });
  const db = openWorkspaceDb(ws);
  const note = saveDocument(db, {
    id: NOTE, meta: { title: '', slug: SLUG, collection: 'notes', status: 'draft', created: '2026-12-19T12:00:00.000Z' },
    blocks: [para('Hi @me.test and @nobody.test')],
  });
  const post = saveDocument(db, {
    id: POST, meta: { title: 'Hello', slug: 'hello', collection: 'posts', status: 'draft', created: '2026-12-19T12:00:00.000Z' },
    blocks: [para('A long article.'), { type: 'code_block', attrs: { language: 'js' }, value: 'x()' }],
  });
  syncDocument(ws, note, { collectionsConfig: {} });
  syncDocument(ws, post, { collectionsConfig: {} });
  db.close();
  git(fx.site, 'add', '-A');
  git(fx.site, 'commit', '-m', 'drafts');
  git(fx.site, 'push');
  standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
  return { VP_CONFIG_DIR: join(fx.root, 'vp-config') };
}

async function start(env, { live = () => false, fetch: fetchImpl = null } = {}) {
  clock = fakeClock();
  app = await startApp({
    port: 0, env, previews: quiet, fetch: fetchImpl || standin.fetch,
    backup: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    bluesky: { checkLive: async () => live(), setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now },
  });
  if (siteId) return; // a restart: the site is still registered
  const added = await api('/api/sites', { method: 'POST', body: { path: fx.site } });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  siteId = added.data.id;
}

async function signIn() {
  const res = await api('/api/services/bluesky', { method: 'PUT', body: { key: `${HANDLE}\n${PASSWORD}` } });
  assert.equal(res.status, 200);
}

/** The site's database, read beside the app's. */
function withDb(fn) {
  const db = openWorkspaceDb(ws);
  try { return fn(db); } finally { db.close(); }
}

describe('share routes', () => {
  test('GET /documents/:id/shares lists the document\'s shares without any post text', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    assert.deepEqual((await api(site(`/documents/${NOTE}/shares`))).data, { shares: [] });
    await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short' } } });
    const got = await api(site(`/documents/${NOTE}/shares`));
    assert.equal(got.status, 200);
    assert.deepEqual(got.data.shares.map((s) => [s.docId, s.kind, s.status]), [[NOTE, 'short', 'sent']]);
    assert.equal(got.data.shares[0].posts, undefined);
    assert.equal((await api(site('/documents/doc_nope/shares'))).status, 404);
  });

  test('a failed send answers 409 with the share; Send sends it later and records it', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    standin.failNext('createRecord');
    const failed = await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short' } } });
    assert.equal(failed.status, 409, JSON.stringify(failed.data));
    assert.equal(failed.data.error, 'bluesky');
    assert.ok(failed.data.message);
    const { shareId } = failed.data;
    assert.ok(shareId);

    const later = await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short', later: true } } });
    assert.equal(later.status, 200, JSON.stringify(later.data));
    const pending = await api(site('/shares/pending'));
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.data.shares.map((s) => [s.id, s.docId, s.title, s.kind]), [[shareId, NOTE, SLUG, 'short']]);
    assert.ok(pending.data.shares[0].error);

    // An edit saved since (not Updated) stays off the live site: its page is not committed.
    withDb((db) => { const cur = getDocument(db, NOTE); syncDocument(ws, saveDocument(db, { ...cur, blocks: [para('Edited, not updated')] }), { collectionsConfig: {} }); });
    const sent = await api(site(`/shares/${shareId}/send`), { method: 'POST' });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.share.status, 'sent');
    assert.equal(posts().length, 1);
    assert.equal(git(fx.remote, 'log', '-1', '--format=%s', 'main'), `Record Bluesky post for ${SLUG}`);
    assert.deepEqual(git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n'), ['data/syndication.json']);
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 0);
  });

  test('a friends-only post cannot be shared', async () => {
    const env = await makeSite();
    withDb((db) => { const cur = getDocument(db, POST); saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } }); });
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card' } } });
    assert.equal(res.status, 400);
    assert.deepEqual(res.data, { error: 'Only public posts can go to Bluesky.' });
  });

  test('nothing pending is sent after a restart', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const shareId = res.data.share.id;
    assert.equal(withDb((db) => getShare(db, shareId)).armed, true);
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 0); // armed: waiting, not pending
    await app.close();
    app = null;

    await start(env, { live: () => true });
    const pending = await api(site('/shares/pending'));
    assert.deepEqual(pending.data.shares.map((s) => [s.id, s.title, s.kind]), [[shareId, 'Hello', 'card']]);
    assert.equal(withDb((db) => getShare(db, shareId)).armed, false);
    await clock.advance(600_000);
    assert.equal(posts().length, 0);

    // Send waits for the live page again, then sends.
    const send = await api(site(`/shares/${shareId}/send`), { method: 'POST' });
    assert.equal(send.status, 200, JSON.stringify(send.data));
    await clock.advance(10_000);
    for (let i = 0; i < 50 && withDb((db) => getShare(db, shareId)).status !== 'sent'; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].embed.$type, 'app.bsky.embed.external');
  });

  test('drop removes the document listing and commits data/syndication.json', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    const before = JSON.parse(git(fx.site, 'show', 'HEAD:data/syndication.json'));
    assert.equal(before.bluesky.length, 1);
    assert.equal(before.standard.documents.length, 1);
    const dropped = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(dropped.status, 200, JSON.stringify(dropped.data));
    assert.equal(dropped.data.share.status, 'dropped');
    assert.equal(dropped.data.status, 'pushed');
    assert.equal(git(fx.remote, 'log', '-1', '--format=%s', 'main'), 'Bluesky: drop share for Hello');
    assert.deepEqual(git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n'), ['data/syndication.json']);
    const after = JSON.parse(git(fx.site, 'show', 'HEAD:data/syndication.json'));
    assert.deepEqual(after.bluesky, []);
    assert.deepEqual(after.standard.documents, []);
    await clock.advance(600_000);
    assert.equal(posts().length, 0);
    // Nothing changed since: a second drop commits nothing.
    const head = git(fx.site, 'rev-parse', 'HEAD');
    const again = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), head);
  });

  test('an Update with no deleteBluesky keeps the Bluesky posts of a post no longer public', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    await clock.advance(10_000);
    await until(() => withDb((db) => getShare(db, shareId)).docStatus === 'linked');
    withDb((db) => { const cur = getDocument(db, POST); saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } }); });
    const up = await api(site(`/documents/${POST}/update`), { method: 'POST', body: {} });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    assert.equal(posts().length, 1);
    const kept = withDb((db) => getShare(db, shareId));
    assert.equal(kept.status, 'sent');
    assert.equal(kept.docStatus, 'deleted');
    // Unpublish keeps its default: no answer deletes.
    const gone = await api(site(`/documents/${POST}/unpublish`), { method: 'POST', body: {} });
    assert.equal(gone.status, 200, JSON.stringify(gone.data));
    assert.equal(posts().length, 0);
  });

  test('a Publish of a published post (an Update) with no deleteBluesky keeps its Bluesky posts too', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    await clock.advance(10_000);
    await until(() => withDb((db) => getShare(db, shareId)).docStatus === 'linked');
    withDb((db) => { const cur = getDocument(db, POST); saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } }); });
    const up = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: {} });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    assert.equal(withDb((db) => getDocument(db, POST)).meta.status, 'published');
    assert.equal(posts().length, 1);
    assert.equal(withDb((db) => getShare(db, shareId)).status, 'sent');
  });

  test('drop of a share whose send failed after its article was written deletes the record', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    standin.failNext('createRecord', { when: (b) => b.collection === 'app.bsky.feed.post' });
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    await clock.advance(10_000);
    await until(() => withDb((db) => getShare(db, shareId)).status === 'failed');
    const failed = withDb((db) => getShare(db, shareId));
    assert.equal(failed.docStatus, 'written');
    const uri = `at://${DID}/${DOC_COLLECTION}/${failed.docRkey}`;
    assert.ok(standin.records.get(uri));
    const dropped = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(dropped.status, 200, JSON.stringify(dropped.data));
    assert.equal(standin.records.get(uri), undefined);
    assert.equal(withDb((db) => getShare(db, shareId)).docStatus, 'deleted');
    assert.equal(posts().length, 0);
  });

  test('a drop whose commit fails still stands, and says why', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    write(fx.site, '.git/index.lock', ''); // git can't commit while this is here
    const dropped = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(dropped.status, 502, JSON.stringify(dropped.data));
    assert.ok(dropped.data.error);
    assert.equal(dropped.data.share.status, 'dropped');
    assert.equal(withDb((db) => getShare(db, shareId)).status, 'dropped');
  });

  test('a sent share with a failed article is listed as "Article record missing"', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    standin.failNext('putRecord', { when: (b) => b.collection === DOC_COLLECTION });
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    await clock.advance(10_000);
    await until(() => withDb((db) => getShare(db, shareId)).status === 'sent');
    await until(() => withDb((db) => getShare(db, shareId)).docStatus === 'failed' && withDb((db) => getShare(db, shareId)).error !== 'Article record not linked yet');
    const pending = await api(site('/shares/pending'));
    assert.deepEqual(pending.data.shares.map((s) => [s.id, s.title, s.kind, s.status, s.docStatus]), [[shareId, 'Hello', 'card', 'sent', 'failed']]);
    assert.ok(pending.data.shares[0].error);
  });

  test('retry-article writes only the record and clears it from the list', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    standin.failNext('putRecord', { when: (b) => b.collection === DOC_COLLECTION });
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    await clock.advance(10_000);
    await until(() => { const s = withDb((db) => getShare(db, shareId)); return s.status === 'sent' && s.docStatus === 'failed' && s.error !== 'Article record not linked yet'; });
    const share = withDb((db) => getShare(db, shareId));
    assert.equal(share.docStatus, 'failed');
    const postWrites = () => standin.calls.filter((c) => c.path.startsWith('/xrpc/com.atproto.repo.createRecord') && c.body?.collection === 'app.bsky.feed.post').length;
    const sentPosts = postWrites();

    // A failed retry keeps it listed, with the new error.
    standin.failNext('putRecord', { when: (b) => b.collection === DOC_COLLECTION });
    const failed = await api(site(`/shares/${shareId}/retry-article`), { method: 'POST' });
    assert.equal(failed.status, 409, JSON.stringify(failed.data));
    assert.equal(failed.data.error, 'bluesky');
    assert.ok(failed.data.message);
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 1);

    const retried = await api(site(`/shares/${shareId}/retry-article`), { method: 'POST' });
    assert.equal(retried.status, 200, JSON.stringify(retried.data));
    assert.equal(retried.data.share.status, 'sent');
    assert.equal(retried.data.share.docStatus, 'linked');
    const record = standin.records.get(`at://${DID}/${DOC_COLLECTION}/${share.docRkey}`);
    assert.deepEqual(record.bskyPostRef, { uri: share.posts[0].uri, cid: share.posts[0].cid });
    assert.equal(posts().length, 1);
    assert.equal(postWrites(), sentPosts);
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 0);

    // Only a missing article can be retried.
    const again = await api(site(`/shares/${shareId}/retry-article`), { method: 'POST' });
    assert.equal(again.status, 409, JSON.stringify(again.data));
    assert.equal((await api(site('/shares/nope/retry-article'), { method: 'POST' })).status, 404);
  });

  test('a share being sent now is not listed as not sent yet', async () => {
    const env = await makeSite();
    // Hold the link put: the share is sent, its record not linked yet (status sent, docStatus failed).
    let release;
    const held = new Promise((r) => { release = r; });
    const holding = async (url, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (String(url).includes('com.atproto.repo.putRecord') && body.includes('bskyPostRef')) await held;
      return standin.fetch(url, init);
    };
    await start(env, { live: () => true, fetch: holding });
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    let sending = null;
    try {
      sending = clock.advance(10_000); // runs the send, which waits on the held put
      await until(() => { const s = withDb((db) => getShare(db, shareId)); return s.status === 'sent' && s.docStatus === 'failed'; });
      assert.equal(withDb((db) => getShare(db, shareId)).status, 'sent');
      // Disarmed while its send runs on (as a cancel does): still not offered for Retry.
      withDb((db) => updateShare(db, shareId, { armed: false }));
      assert.equal((await api(site('/shares/pending'))).data.shares.length, 0);
    } finally {
      release();
      await sending;
    }
    await until(() => withDb((db) => getShare(db, shareId)).docStatus === 'linked');
  });

  test('drop of a share that is only missing its article is refused', async () => {
    const env = await makeSite();
    const shareId = withDb((db) => {
      const made = createShare(db, { docId: POST, kind: 'card', did: DID, posts: [{ text: 'One', images: [], card: null }] });
      const sent = made.posts.map((p) => ({ ...p, cid: 'bafyreisent' }));
      return updateShare(db, made.id, { status: 'sent', posts: sent, docStatus: 'failed', error: 'Bluesky was down.' }).id;
    });
    await start(env);
    const res = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.deepEqual(res.data, { error: 'The post is on Bluesky already; only its article record is missing. Retry it, or unpublish the post to delete it.' });
    assert.equal(withDb((db) => getShare(db, shareId)).status, 'sent');
  });

  test('preview shows each post with its count, and warns about unknown mentions', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const short = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short' } });
    assert.equal(short.status, 200, JSON.stringify(short.data));
    assert.deepEqual(short.data.posts, [{ text: 'Hi @me.test and @nobody.test', count: 28, images: [], card: null }]);
    assert.deepEqual(short.data.warnings, ["@nobody.test isn't a Bluesky account, so it will go out as plain text."]);
    const thread = await api(site(`/documents/${POST}/shares/preview`), { method: 'POST', body: { kind: 'thread' } });
    assert.equal(thread.status, 200);
    assert.equal(thread.data.omitted.code, 1);
    assert.equal(thread.data.posts[0].card.uri, 'https://example.com/posts/hello/');
    const card = await api(site(`/documents/${POST}/shares/preview`), { method: 'POST', body: { kind: 'card', text: 'Read it' } });
    assert.equal(card.data.posts[0].text, 'Read it');
    assert.equal(card.data.posts[0].count, 7);
    const bad = await api(site(`/documents/${POST}/shares/preview`), { method: 'POST', body: { kind: 'poem' } });
    assert.equal(bad.status, 400);
  });

  test('preview of a short post can use the blocks on screen instead of the saved ones', async () => {
    const env = await makeSite();
    await start(env);
    const blocks = [{ type: 'paragraph', children: [{ type: 'text', value: 'Typed just now' }] }];
    const shown = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short', blocks } });
    assert.equal(shown.status, 200, JSON.stringify(shown.data));
    assert.equal(shown.data.posts[0].text, 'Typed just now');
    assert.equal(shown.data.posts[0].count, 14);
    const bad = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short', blocks: 'nope' } });
    assert.equal(bad.status, 400);
  });

  test('preview says whether the post can be shared, and rejects blocks it cannot read', async () => {
    const env = await makeSite();
    await start(env);
    const open = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short' } });
    assert.equal(open.data.shareable, true);
    // the access chosen on screen counts before it is saved
    const friends = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short', access: 'friends' } });
    assert.equal(friends.data.shareable, false);
    // a section's level counts too
    write(fx.site, 'config/sections.json', JSON.stringify([{ id: 'inner', label: 'Inner', access: 'private' }]));
    withDb((db) => { const cur = getDocument(db, NOTE); saveDocument(db, { ...cur, meta: { ...cur.meta, section: 'inner' } }); });
    const floor = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short' } });
    assert.equal(floor.data.shareable, false);
    const bad = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short', blocks: [{ type: 'paragraph', children: 'abc' }] } });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, "Those blocks can't be previewed.");
  });

  test('preview warns when the card image cannot be sent', async () => {
    const env = await makeSite();
    withDb((db) => { const cur = getDocument(db, POST); saveDocument(db, { ...cur, meta: { ...cur.meta, image: 'https://elsewhere.example/x.jpg' } }); });
    await start(env);
    const card = await api(site(`/documents/${POST}/shares/preview`), { method: 'POST', body: { kind: 'card', text: 'Read it' } });
    assert.equal(card.status, 200, JSON.stringify(card.data));
    assert.ok(card.data.warnings.includes("The card's image can't be sent, so the card will go out without one."), JSON.stringify(card.data.warnings));
  });

  test('a failed share that is waiting again is not listed as not sent yet', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    withDb((db) => updateShare(db, shareId, { status: 'failed', error: 'Bluesky was down.' }));
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 0);
    withDb((db) => updateShare(db, shareId, { armed: false }));
    assert.equal((await api(site('/shares/pending'))).data.shares.length, 1);
  });

  test('a waiting card is not sent once the post is made friends-only', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    withDb((db) => { const cur = getDocument(db, POST); saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } }); });
    await clock.advance(10_000);
    for (let i = 0; i < 50 && withDb((db) => getShare(db, shareId)).armed; i += 1) await new Promise((r) => setTimeout(r, 20));
    const kept = withDb((db) => getShare(db, shareId));
    assert.equal(kept.status, 'reserved');
    assert.equal(kept.error, 'The post is no longer public, so nothing was sent.');
    assert.equal(posts().length, 0);
  });
  test('previews with a mention never sign in to Bluesky', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    for (let i = 0; i < 10; i += 1) {
      const res = await api(site(`/documents/${NOTE}/shares/preview`), { method: 'POST', body: { kind: 'short' } });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      assert.deepEqual(res.data.warnings, ["@nobody.test isn't a Bluesky account, so it will go out as plain text."]);
    }
    assert.equal(signIns(), 0);
  });

  test('a Publish, a waiting card sent later and an Unpublish sign in once', async () => {
    const env = await makeSite();
    await start(env, { live: () => true });
    await signIn();
    const short = await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short' } } });
    assert.equal(short.status, 200, JSON.stringify(short.data));
    const card = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    assert.equal(card.status, 200, JSON.stringify(card.data));
    await clock.advance(10_000);
    await until(() => withDb((db) => getShare(db, card.data.share.id)).status === 'sent');
    assert.equal(posts().length, 2);
    const gone = await api(site(`/documents/${POST}/unpublish`), { method: 'POST', body: {} });
    assert.equal(gone.status, 200, JSON.stringify(gone.data));
    assert.equal(posts().length, 1);
    assert.equal(signIns(), 1);
    // A new key saved on Services is used from the next send on.
    await api('/api/services/bluesky', { method: 'PUT', body: { key: `${HANDLE}\nwrong-pass` } });
    const refused = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'Again' } } });
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.equal(refused.data.message, "Bluesky didn't accept that app password.");
  });

  test('switching Bluesky off on Services stops sending', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const first = await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short' } } });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const off = await api('/api/services/bluesky', { method: 'PUT', body: { enabled: false } });
    assert.equal(off.status, 200);
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.equal(res.data.message, 'Turn Bluesky on in Services first.');
    assert.equal(posts().length, 1);
  });

  test('drop refuses a thread with a part on Bluesky already', async () => {
    const env = await makeSite();
    const shareId = withDb((db) => {
      const made = createShare(db, { docId: POST, kind: 'thread', did: DID, posts: ['One', 'Two', 'Three'].map((text) => ({ text, images: [], card: null })) });
      const sent = made.posts.map((p, i) => (i === 0 ? { ...p, cid: 'bafyreisent' } : p));
      return updateShare(db, made.id, { status: 'failed', posts: sent, error: 'Bluesky was down.' }).id;
    });
    await start(env);
    const res = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.deepEqual(res.data, { error: 'Part 1 is on Bluesky already. Send the rest, or unpublish the post to delete it.' });
    assert.equal(withDb((db) => getShare(db, shareId)).status, 'failed');
  });

  test('a short post that failed on a draft is listed as not sent yet', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    standin.failNext('createRecord');
    const failed = await api(site(`/documents/${NOTE}/publish`), { method: 'POST', body: { share: { kind: 'short' } } });
    assert.equal(failed.status, 409, JSON.stringify(failed.data));
    assert.equal(withDb((db) => getDocument(db, NOTE)).meta.status, 'draft');
    const pending = await api(site('/shares/pending'));
    assert.deepEqual(pending.data.shares.map((s) => s.id), [failed.data.shareId]);
  });

  test('Send after a crash commits the short post\'s page with the syndication file', async () => {
    const env = await makeSite();
    // Published and its share reserved, then VP quit before the commit.
    const shareId = withDb((db) => {
      const cur = getDocument(db, NOTE);
      const saved = saveDocument(db, { ...cur, meta: { ...cur.meta, status: 'published', published: '2026-12-19T12:00:00.000Z' } });
      syncDocument(ws, saved, { collectionsConfig: {} });
      return createShare(db, { docId: NOTE, kind: 'short', did: DID, posts: [{ text: 'Hi', images: [], card: null }] }).id;
    });
    await start(env);
    await signIn();
    const sent = await api(site(`/shares/${shareId}/send`), { method: 'POST' });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const files = git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n').filter(Boolean).sort();
    assert.ok(files.includes('data/syndication.json'), files.join(' '));
    assert.ok(files.some((f) => f.startsWith('src/notes/') && f.includes(SLUG)), files.join(' '));
    assert.equal(git(fx.site, 'status', '--porcelain', '--', 'src/notes'), '');
  });
});
