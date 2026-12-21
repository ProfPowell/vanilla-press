import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  setPublished, BlueskySendError, PublishRejectedError, publishErrorResponse,
} from '../../src/app/publish.js';
import * as realGit from '../../src/git/git.js';
import { ensureInstalled, runBuild } from '../../src/app/site-process.js';
import { resolveWorkspace, openWorkspaceDb } from '../../src/workspace/workspace.js';
import { getDocument, saveDocument } from '../../src/store/content.js';
import { syncDocument } from '../../src/sync/to-site.js';
import { sharesForDoc, getShare, createShare, updateShare } from '../../src/bluesky/shares.js';
import { sendShare } from '../../src/bluesky/sender.js';
import { unpublishStep, recordSyndication } from '../../src/app/publish-bluesky.js';
import { createShareRunner } from '../../src/bluesky/runner.js';
import { shareArticle } from '../../src/app/share-routes.js';
import { createBlueskyClient } from '../../src/bluesky/client.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';
import { makeGitSite, fakeClock, git, write } from './git-site-fixture.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const HANDLE = 'me.test';
const DID = 'did:plc:publishdid1234567890abc';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const NOTE = 'doc_note0001';
const POST = 'doc_post0001';
const SLUG = 'n-20261219-120000';
const para = (text) => ({ type: 'paragraph', children: [{ type: 'text', value: text }] });

let fx, db, standin, runner;
afterEach(async () => {
  runner?.close();
  runner = null;
  db?.close();
  db = null;
  if (standin) await standin.close();
  standin = null;
  if (fx) rmSync(fx.root, { recursive: true, force: true });
  fx = null;
});

/** A git site that archives the stand-in's account, with a short note and a long post as drafts. */
async function setup() {
  fx = makeGitSite();
  write(fx.site, 'config/social.json', JSON.stringify({ accounts: [{ service: 'bluesky', handle: HANDLE, did: DID, archive: true }] }));
  const ws = resolveWorkspace({ site: fx.site, env: {}, repoRoot });
  db = openWorkspaceDb(ws);
  const note = saveDocument(db, {
    id: NOTE, meta: { title: '', slug: SLUG, collection: 'notes', status: 'draft', created: '2026-12-19T12:00:00.000Z' },
    blocks: [para('Hello from my site.')],
  });
  const post = saveDocument(db, {
    id: POST, meta: { title: 'Hello', slug: 'hello', collection: 'posts', status: 'draft', created: '2026-12-19T12:00:00.000Z', description: 'A first post' },
    blocks: [para('A long article.')],
  });
  syncDocument(ws, note, { collectionsConfig: {} });
  syncDocument(ws, post, { collectionsConfig: {} });
  git(fx.site, 'add', '-A');
  git(fx.site, 'commit', '-m', 'drafts');
  git(fx.site, 'push');
  standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
  return ws;
}

const openClient = () => createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: standin.fetch });
const noMedia = async () => { throw new Error('no media expected'); };
const deps = (bluesky = {}, extra = {}) => ({
  ensureInstalled, runBuild, ...realGit, collectionsConfig: {}, ...extra,
  bluesky: { openClient, readMedia: noMedia, editsEnabled: () => false, ...bluesky },
});
const posts = () => [...standin.records.values()].filter((r) => r.$type === 'app.bsky.feed.post');
const committed = (rev, path) => JSON.parse(git(fx.site, 'show', `${rev}:${path}`));
const changedIn = (rev) => git(fx.site, 'show', '--name-only', '--format=', rev).split('\n');
const withNote = (text) => { const cur = getDocument(db, NOTE); saveDocument(db, { ...cur, blocks: [para(text)] }); };
const calls = (op) => standin.calls.filter((c) => c.path.startsWith(`/xrpc/com.atproto.repo.${op}`) && c.status === 200);

describe('Bluesky at Publish', () => {
  test('a short post is sent before the commit and the commit lists it', async () => {
    const ws = await setup();
    let postsAtCommit = null;
    const commitPaths = async (...args) => { postsAtCommit = posts().length; return realGit.commitPaths(...args); };
    const res = await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps({}, { commitPaths }) });
    assert.equal(res.status, 'pushed');
    assert.equal(postsAtCommit, 1);
    const [record] = posts();
    assert.equal(record.text, 'Hello from my site.');
    const [share] = sharesForDoc(db, NOTE);
    assert.equal(share.status, 'sent');
    assert.equal(res.share.id, share.id);
    assert.ok(changedIn('HEAD').includes('data/syndication.json'));
    assert.deepEqual(committed('HEAD', 'data/syndication.json'), { bluesky: [{ uri: share.posts[0].uri, page: `/notes/${SLUG}/`, part: 1 }] });
    assert.equal(git(fx.remote, 'rev-parse', 'main'), git(fx.site, 'rev-parse', 'HEAD'));
  });

  test('a long short post is sent as a thread with replies chained', async () => {
    const ws = await setup();
    const long = 'This is one sentence of the note. '.repeat(20).trim();
    withNote(long);
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() });
    const sent = posts();
    assert.ok(sent.length >= 3);
    assert.equal(sent[0].reply, undefined);
    assert.equal(sent[1].reply.root.uri, [...standin.records.keys()][0]);
    assert.ok(sent[2].reply.parent.uri);
    assert.ok(sent[0].text.endsWith(` 1/${sent.length}`));
  });

  test('a failed send publishes nothing until the owner says publish anyway', async () => {
    const ws = await setup();
    const before = git(fx.site, 'rev-parse', 'HEAD');
    standin.failNext('createRecord');
    let thrown;
    await assert.rejects(
      setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() }),
      (err) => { thrown = err; return err instanceof BlueskySendError; },
    );
    const [share] = sharesForDoc(db, NOTE);
    assert.equal(share.status, 'failed');
    assert.deepEqual(publishErrorResponse(thrown), { status: 409, body: { error: 'bluesky', message: thrown.message, shareId: share.id } });
    assert.ok(thrown.message);
    assert.equal(getDocument(db, NOTE).meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), before);
    assert.equal(posts().length, 0);

    const res = await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short', later: true }, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(getDocument(db, NOTE).meta.status, 'published');
    assert.equal(sharesForDoc(db, NOTE).length, 1);
    assert.equal(getShare(db, share.id).status, 'failed');
    assert.equal(posts().length, 0);
  });

  test('a wrong account refuses before anything is committed', async () => {
    const ws = await setup();
    const before = git(fx.site, 'rev-parse', 'HEAD');
    const other = () => { throw new Error('This app password is for other.test, but your site archives a different Bluesky account.'); };
    await assert.rejects(
      setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps({ openClient: other }) }),
      (err) => err instanceof BlueskySendError && /different Bluesky account/.test(err.message),
    );
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), before);
    assert.equal(getDocument(db, NOTE).meta.status, 'draft');
  });

  let targets = [];
  function cardRunner(liveOn) {
    const clock = fakeClock();
    let checks = 0;
    targets = [];
    runner = createShareRunner({
      db, openClient, readMedia: noMedia,
      article: async (docId) => shareArticle(fx.site, getDocument(db, docId), {}),
      checkLive: async (t) => { checks += 1; targets.push(t); return liveOn(checks); },
      setTimer: clock.setTimer, clearTimer: clock.clearTimer, now: clock.now,
    });
    return clock;
  }

  test('link card waits for the live page and is kept when it never comes', async () => {
    const ws = await setup();
    const clock = cardRunner(() => false);
    const res = await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    assert.equal(res.status, 'pushed');
    const [share] = sharesForDoc(db, POST);
    assert.equal(share.status, 'reserved');
    assert.equal(share.armed, true);
    // The reserved uri is in the publish commit, so the deploy's notes sync skips it.
    assert.deepEqual(committed('HEAD', 'data/syndication.json').bluesky, [{ uri: share.posts[0].uri, page: '/posts/hello/', part: 1 }]);
    await clock.advance(300_000);
    await runner.idle();
    assert.equal(posts().length, 0);
    const kept = getShare(db, share.id);
    assert.equal(kept.status, 'reserved');
    assert.equal(kept.armed, false);
    assert.equal(kept.error, 'The page was not live yet, so nothing was sent.');
  });

  test('a card share lists its document and publication in the commit, and a later share reuses the publication', async () => {
    const ws = await setup();
    cardRunner(() => false);
    await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    const [share] = sharesForDoc(db, POST);
    const first = committed('HEAD', 'data/syndication.json');
    assert.deepEqual(first.standard.documents, [{ page: '/posts/hello/', uri: `at://${DID}/site.standard.document/${share.docRkey}` }]);
    assert.match(first.standard.publication, new RegExp(`^at://${DID}/site\\.standard\\.publication/`));
    // A short note's share changes nothing about the publication.
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() });
    const second = committed('HEAD', 'data/syndication.json');
    assert.equal(second.standard.publication, first.standard.publication);
    assert.deepEqual(second.standard.documents, first.standard.documents);
  });

  test('a second card share lists a second document under the same publication', async () => {
    const ws = await setup();
    cardRunner(() => false);
    await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    const first = committed('HEAD', 'data/syndication.json');
    const other = saveDocument(db, {
      id: 'doc_post0002', meta: { title: 'Again', slug: 'again', collection: 'posts', status: 'draft', created: '2026-12-19T13:00:00.000Z', description: 'Another' },
      blocks: [para('Another long article.')],
    });
    syncDocument(ws, other, { collectionsConfig: {} });
    await setPublished({ ws, db, docId: 'doc_post0002', publish: true, share: { kind: 'card', text: 'Again' }, deps: deps({ runner }) });
    const second = committed('HEAD', 'data/syndication.json');
    assert.equal(second.standard.publication, first.standard.publication);
    assert.deepEqual(second.standard.documents.map((d) => d.page), ['/posts/again/', '/posts/hello/']);
  });

  test('recordSyndication sorts documents and mints the publication under the newest listed share\'s did', async () => {
    const ws = await setup();
    const did2 = 'did:plc:otheraccount1234567890ab';
    for (const [id, slug] of [[POST, 'hello'], ['doc_post0002', 'again']]) {
      const cur = getDocument(db, id) || saveDocument(db, { id, meta: { title: slug, slug, collection: 'posts', status: 'draft', created: '2026-12-19T13:00:00.000Z' }, blocks: [para('x')] });
      saveDocument(db, { ...cur, meta: { ...cur.meta, status: 'published' } });
    }
    const a = createShare(db, { docId: POST, kind: 'card', posts: [{ text: 'a', images: [], card: null }], did: DID });
    const b = createShare(db, { docId: 'doc_post0002', kind: 'thread', posts: [{ text: 'b', images: [], card: null }], did: did2 });
    assert.equal(recordSyndication(ws, db, {}), true);
    const std = JSON.parse(readFileSync(join(fx.site, 'data/syndication.json'), 'utf8')).standard;
    assert.deepEqual(std.documents, [
      { page: '/posts/again/', uri: `at://${did2}/site.standard.document/${b.docRkey}` },
      { page: '/posts/hello/', uri: `at://${DID}/site.standard.document/${a.docRkey}` },
    ]);
    assert.match(std.publication, new RegExp(`^at://${did2}/site\\.standard\\.publication/`));
  });

  test('link card is sent once the page is live', async () => {
    const ws = await setup();
    const clock = cardRunner((n) => n >= 2);
    await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    await clock.advance(20_000);
    await runner.idle();
    const sent = posts();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, 'New post');
    assert.equal(sent[0].embed.$type, 'app.bsky.embed.external');
    assert.equal(sent[0].embed.external.uri, 'https://example.com/posts/hello/');
    assert.equal(sent[0].embed.external.title, 'Hello');
    const [share] = sharesForDoc(db, POST);
    assert.equal(share.status, 'sent');
    // Its article record: in the publication the publish commit named, linked to the card.
    assert.equal(share.docStatus, 'linked');
    const { standard } = JSON.parse(readFileSync(join(fx.site, 'data', 'syndication.json'), 'utf8'));
    const doc = standin.records.get(`at://${DID}/site.standard.document/${share.docRkey}`);
    assert.equal(doc.site, standard.publication);
    assert.equal(doc.path, '/posts/hello/');
    assert.equal(doc.title, 'Hello');
    assert.equal(doc.description, 'A first post');
    assert.equal(doc.textContent, 'A long article.');
    assert.deepEqual(doc.bskyPostRef, { uri: share.posts[0].uri, cid: share.posts[0].cid });
    assert.equal(standin.records.get(standard.publication).url, 'https://example.com');
  });

  test('an Update does not make a second share for a post that has one', async () => {
    const ws = await setup();
    cardRunner(() => false);
    await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    await setPublished({ ws, db, docId: POST, publish: true, update: true, share: { kind: 'thread' }, deps: deps({ runner }) });
    assert.equal(sharesForDoc(db, POST).length, 1);
  });

  test('a friends-only post cannot be shared', async () => {
    const ws = await setup();
    const cur = getDocument(db, POST);
    saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } });
    const before = git(fx.site, 'rev-parse', 'HEAD');
    await assert.rejects(
      setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card' }, deps: deps() }),
      (err) => err instanceof PublishRejectedError && err.status === 400 && err.body.error === 'Only public posts can go to Bluesky.',
    );
    assert.equal(getDocument(db, POST).meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), before);
    assert.equal(sharesForDoc(db, POST).length, 0);
  });

  test('an Update of a sent short post that is no longer public leaves Bluesky as it is', async () => {
    const ws = await setup();
    const on = deps({ editsEnabled: () => true });
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: on });
    const cur = getDocument(db, NOTE);
    saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } });
    const res = await setPublished({ ws, db, docId: NOTE, publish: true, update: true, share: { kind: 'short' }, deps: on });
    assert.equal(res.blueskyNotEdited, true);
    assert.equal(calls('putRecord').length, 0);
    assert.equal(posts().length, 1);
  });

  test('a first Publish of a friends-only short post still refuses with 400', async () => {
    const ws = await setup();
    const cur = getDocument(db, NOTE);
    saveDocument(db, { ...cur, meta: { ...cur.meta, access: 'friends' } });
    await assert.rejects(
      setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() }),
      (err) => err instanceof PublishRejectedError && err.status === 400 && err.body.error === 'Only public posts can go to Bluesky.',
    );
  });

  function editNote(ws, text) {
    const cur = getDocument(db, NOTE);
    const next = saveDocument(db, { ...cur, blocks: [para(text)] });
    syncDocument(ws, next, { collectionsConfig: {}, previousDoc: cur });
  }

  test('update within five minutes edits the post once when edits are on', async () => {
    const ws = await setup();
    const on = deps({ editsEnabled: () => true });
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: on });
    editNote(ws, 'Hello from my site, fixed.');
    const first = await setPublished({ ws, db, docId: NOTE, publish: true, update: true, share: { kind: 'short' }, deps: on });
    assert.equal(first.blueskyNotEdited, undefined);
    assert.equal(calls('putRecord').length, 1);
    const [share] = sharesForDoc(db, NOTE);
    assert.ok(share.editedAt);
    assert.equal(posts()[0].text, 'Hello from my site, fixed.');
    editNote(ws, 'Hello from my site, fixed again.');
    const second = await setPublished({ ws, db, docId: NOTE, publish: true, update: true, share: { kind: 'short' }, deps: on });
    assert.equal(second.blueskyNotEdited, true);
    assert.equal(calls('putRecord').length, 1);
    assert.equal(posts()[0].text, 'Hello from my site, fixed.');
  });

  test('update leaves Bluesky as is when edits are off', async () => {
    const ws = await setup();
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() });
    editNote(ws, 'Changed.');
    const res = await setPublished({ ws, db, docId: NOTE, publish: true, update: true, share: { kind: 'short' }, deps: deps() });
    assert.equal(res.blueskyNotEdited, true);
    assert.equal(calls('putRecord').length, 0);
    assert.equal(sharesForDoc(db, NOTE).length, 1);
  });

  test('unpublish deletes the Bluesky posts and their syndication entries', async () => {
    const ws = await setup();
    // An entry VP didn't write stays.
    write(fx.site, 'data/syndication.json', `${JSON.stringify({ bluesky: [{ uri: 'at://did:plc:else/app.bsky.feed.post/abc', page: '/notes/old/', part: 1 }] }, null, 2)}\n`);
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() });
    assert.equal(posts().length, 1);
    assert.equal(committed('HEAD', 'data/syndication.json').bluesky.length, 2);
    const res = await setPublished({ ws, db, docId: NOTE, publish: false, deps: deps() });
    assert.equal(res.kind, 'unpublish');
    assert.equal(posts().length, 0);
    assert.equal(sharesForDoc(db, NOTE)[0].status, 'deleted');
    assert.ok(changedIn('HEAD').includes('data/syndication.json'));
    assert.deepEqual(committed('HEAD', 'data/syndication.json'), { bluesky: [{ uri: 'at://did:plc:else/app.bsky.feed.post/abc', page: '/notes/old/', part: 1 }] });
    assert.equal(readFileSync(join(fx.site, 'data/syndication.json'), 'utf8').endsWith('}\n'), true);
  });

  test('unpublish with deleteBluesky false keeps the posts and their entries', async () => {
    const ws = await setup();
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: deps() });
    await setPublished({ ws, db, docId: NOTE, publish: false, deleteBluesky: false, deps: deps() });
    assert.equal(posts().length, 1);
    assert.equal(sharesForDoc(db, NOTE)[0].status, 'sent');
    assert.equal(committed('HEAD', 'data/syndication.json').bluesky.length, 1);
  });

  test('a post with no share leaves the syndication file alone', async () => {
    const ws = await setup();
    await setPublished({ ws, db, docId: POST, publish: true, deps: deps() });
    assert.equal(existsSync(join(fx.site, 'data/syndication.json')), false);
    assert.equal(standin.calls.length, 0);
  });

  test('an Update while a card waits refreshes its posts and waits for the new page', async () => {
    const ws = await setup();
    const clock = cardRunner(() => false);
    await setPublished({ ws, db, docId: POST, publish: true, share: { kind: 'card', text: 'New post' }, deps: deps({ runner }) });
    const before = sharesForDoc(db, POST)[0];
    const cur = getDocument(db, POST);
    const next = saveDocument(db, { ...cur, meta: { ...cur.meta, title: 'Hello again' }, blocks: [para('A longer article now.')] });
    syncDocument(ws, next, { collectionsConfig: {}, previousDoc: cur });
    await setPublished({ ws, db, docId: POST, publish: true, update: true, deps: deps({ runner }) });
    const [share] = sharesForDoc(db, POST);
    assert.equal(sharesForDoc(db, POST).length, 1);
    assert.equal(share.posts[0].card.title, 'Hello again');
    assert.equal(share.posts[0].text, 'New post');
    assert.equal(share.posts[0].rkey, before.posts[0].rkey);
    assert.equal(share.armed, true);
    await clock.advance(10_000);
    await runner.idle();
    assert.equal(clock.pending(), 1); // one wait, not two
    assert.ok(targets.at(-1).expectedText.includes('A longer article now.'));
  });

  test('unpublish waits for a send in flight, then deletes what it sent', async () => {
    await setup();
    const client = await openClient();
    const share = createShare(db, { docId: NOTE, kind: 'short', did: DID, armed: true, posts: [{ text: 'Racing', images: [], card: null }] });
    const sending = sendShare({ db, share, client, readMedia: noMedia });
    const res = await unpublishStep({ db, shares: [share], deleteBluesky: true, bsky: { openClient, runner: null } });
    await sending;
    assert.equal(res.notDeleted, false);
    assert.equal(posts().length, 0);
    assert.equal(getShare(db, share.id).status, 'deleted');
  });

  test('publishing again after unpublish keeps the sent post and says nothing about edits', async () => {
    const ws = await setup();
    const on = deps({ editsEnabled: () => true });
    await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: on });
    await setPublished({ ws, db, docId: NOTE, publish: false, deleteBluesky: false, deps: on });
    editNote(ws, 'Back again.');
    const res = await setPublished({ ws, db, docId: NOTE, publish: true, share: { kind: 'short' }, deps: on });
    assert.equal(res.kind, 'publish');
    assert.equal(res.blueskyNotEdited, undefined);
    assert.equal(calls('putRecord').length, 0);
    assert.equal(sharesForDoc(db, NOTE).length, 1);
    assert.equal(posts().length, 1);
  });
  test('unpublish deletes the sent part of a dropped thread', async () => {
    await setup();
    const client = await openClient();
    const made = createShare(db, { docId: POST, kind: 'thread', did: DID, armed: true, posts: [{ text: 'One', images: [], card: null }] });
    write(fx.site, 'data/syndication.json', JSON.stringify({ bluesky: [], standard: { publication: `at://${DID}/site.standard.publication/3lpubpubpubp2`, documents: [] } }));
    const sent = await sendShare({ db, share: made, client, readMedia: noMedia, article: await shareArticle(fx.site, getDocument(db, POST), {}) });
    assert.equal(posts().length, 1);
    const dropped = updateShare(db, sent.id, { status: 'dropped', armed: false }); // dropped before Drop refused it
    const res = await unpublishStep({ db, shares: [dropped], deleteBluesky: true, bsky: { openClient, runner: null } });
    assert.equal(res.notDeleted, false);
    assert.equal(posts().length, 0);
    assert.equal(getShare(db, sent.id).status, 'deleted');
  });
});
