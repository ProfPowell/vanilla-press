import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { resolveWorkspace, openWorkspaceDb } from '../../src/workspace/workspace.js';
import { saveDocument, getDocument } from '../../src/store/content.js';
import { syncDocument } from '../../src/sync/to-site.js';
import { getShare, updateShare } from '../../src/bluesky/shares.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';
import { makeGitSite, fakeClock, git, write } from './git-site-fixture.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const HANDLE = 'me.test';
const DID = 'did:plc:routesdid1234567890abcd';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const NOTE = 'doc_note0001';
const POST = 'doc_post0001';
const SLUG = 'n-20261219-120000';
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

async function start(env, { live = () => false } = {}) {
  clock = fakeClock();
  app = await startApp({
    port: 0, env, previews: quiet, fetch: standin.fetch,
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

  test('drop keeps the share from going out and its entries leave on the next commit', async () => {
    const env = await makeSite();
    await start(env);
    await signIn();
    const res = await api(site(`/documents/${POST}/publish`), { method: 'POST', body: { share: { kind: 'card', text: 'New post' } } });
    const shareId = res.data.share.id;
    assert.equal(JSON.parse(git(fx.site, 'show', 'HEAD:data/syndication.json')).bluesky.length, 1);
    const dropped = await api(site(`/shares/${shareId}/drop`), { method: 'POST' });
    assert.equal(dropped.status, 200);
    assert.equal(dropped.data.share.status, 'dropped');
    await clock.advance(600_000);
    assert.equal(posts().length, 0);
    const update = await api(site(`/documents/${POST}/update`), { method: 'POST', body: {} });
    assert.equal(update.status, 200, JSON.stringify(update.data));
    assert.deepEqual(JSON.parse(git(fx.site, 'show', 'HEAD:data/syndication.json')).bluesky, []);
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
});
