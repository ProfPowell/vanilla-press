import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createShare, getShare, updateShare } from '../../src/bluesky/shares.js';
import { sendShare, writeArticle } from '../../src/bluesky/sender.js';
import { fitForBluesky } from '../../src/bluesky/images.js';
import { createBlueskyClient } from '../../src/bluesky/client.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';

const HANDLE = 'tester.test';
const DID = 'did:plc:testdid1234567890abcdef';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const NOW = () => new Date('2026-12-19T12:00:00.000Z');
const post = (text, extra = {}) => ({ text, images: [], card: null, ...extra });
const noMedia = async () => { throw new Error('no media expected'); };
const keepImage = async (bytes, mimeType) => ({ bytes, mimeType });
const PUB_RKEY = '3lpubpubpubp2';
const PUB_URI = `at://${DID}/site.standard.publication/${PUB_RKEY}`;

/** A site folder whose data/syndication.json names `publication` (none when null). */
function makeSite(publication = PUB_URI) {
  const dir = mkdtempSync(join(tmpdir(), 'vp-sender-'));
  mkdirSync(join(dir, 'data'));
  const standard = publication ? { publication, documents: [] } : { documents: [] };
  writeFileSync(join(dir, 'data', 'syndication.json'), `${JSON.stringify({ bluesky: [], standard }, null, 2)}\n`);
  return dir;
}

/** What a card or thread's standard.site records say. */
const articleIn = (siteDir, extra = {}) => ({
  siteDir,
  site: { url: 'https://example.com/', name: 'Example', description: 'An example site' },
  doc: { meta: { title: 'Hello' }, blocks: [] },
  pagePath: '/posts/hello/',
  text: 'Hello, world.',
  ...extra,
});

describe('bluesky sender', () => {
  let standin;
  let db;
  let siteDir;
  afterEach(async () => {
    if (standin) await standin.close();
    standin = null;
    if (db) db.close();
    db = null;
    if (siteDir) rmSync(siteDir, { recursive: true, force: true });
    siteDir = null;
  });
  const article = () => articleIn(siteDir);

  async function setup() {
    standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
    db = new Database(':memory:');
    migrate(db);
    siteDir = makeSite();
    const client = await createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: standin.fetch });
    return client;
  }
  const record = (p) => standin.records.get(p.uri);
  const isPost = (c) => c.body && c.body.collection === 'app.bsky.feed.post';
  const creates = () => standin.calls.filter((c) => c.path.startsWith('/xrpc/com.atproto.repo.createRecord') && c.status === 200 && isPost(c));
  const postCount = () => [...standin.records.keys()].filter((u) => u.includes('/app.bsky.feed.post/')).length;

  it('sends a thread with reply references and facets', async () => {
    const client = await setup();
    const share = createShare(db, {
      docId: 'd', kind: 'thread', did: DID, armed: true,
      posts: [post('First, see https://example.com/a 1/3'), post('Second 1/3 #notes'), post('Third — café 日本 @tester.test 3/3')],
    });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.sentAt, '2026-12-19T12:00:00.000Z');
    assert.equal(done.error, null);
    assert.deepEqual(getShare(db, share.id), done);
    const [p1, p2, p3] = done.posts;
    for (const p of done.posts) assert.ok(p.cid);
    const r1 = record(p1); const r2 = record(p2); const r3 = record(p3);
    assert.equal(r1.$type, 'app.bsky.feed.post');
    assert.equal(r1.createdAt, '2026-12-19T12:00:00.000Z');
    assert.deepEqual(r1.langs, ['en']);
    assert.equal(r1.reply, undefined);
    assert.deepEqual(r2.reply, { root: { uri: p1.uri, cid: p1.cid }, parent: { uri: p1.uri, cid: p1.cid } });
    assert.deepEqual(r3.reply, { root: { uri: p1.uri, cid: p1.cid }, parent: { uri: p2.uri, cid: p2.cid } });
    const link = r1.facets.find((f) => f.features[0].$type === 'app.bsky.richtext.facet#link');
    assert.equal(link.features[0].uri, 'https://example.com/a');
    assert.equal(Buffer.from(r1.text).subarray(link.index.byteStart, link.index.byteEnd).toString(), 'https://example.com/a');
    assert.deepEqual(r2.facets[0].features, [{ $type: 'app.bsky.richtext.facet#tag', tag: 'notes' }]);
    const mention = r3.facets.find((f) => f.features[0].$type === 'app.bsky.richtext.facet#mention');
    assert.equal(mention.features[0].did, DID);
    assert.equal(Buffer.from(r3.text).subarray(mention.index.byteStart, mention.index.byteEnd).toString(), '@tester.test');
  });

  it('resumes a half-sent thread without duplicates', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'thread', did: DID, armed: true, posts: [post('one 1/3'), post('two 2/3'), post('three 3/3')] });
    standin.failNext('createRecord', { when: (b) => b.rkey === share.posts[1].rkey });
    const first = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(first.status, 'failed');
    assert.ok(first.error);
    assert.ok(first.posts[0].cid);
    assert.equal(first.posts[1].cid, null);
    assert.deepEqual(getShare(db, share.id), first);
    const second = await sendShare({ db, share: getShare(db, share.id), client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(second.status, 'sent');
    assert.equal(second.error, null);
    assert.equal(postCount(), 3);
    assert.equal(creates().length, 3);
    assert.equal(second.posts[0].cid, first.posts[0].cid);
    assert.equal(record(second.posts[1]).reply.root.uri, share.posts[0].uri);
    // A third send has nothing to do.
    const third = await sendShare({ db, share: second, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(third.status, 'sent');
    assert.equal(postCount(), 3);
  });

  it('a post that already exists counts as sent', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hello')] });
    // As if a send got through but the answer was lost before VP saved it.
    const made = await client.createRecord({ collection: 'app.bsky.feed.post', rkey: share.posts[0].rkey, record: { $type: 'app.bsky.feed.post', text: 'hello', createdAt: NOW().toISOString() } });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.posts[0].cid, made.cid);
    assert.equal(standin.records.size, 1);
    assert.equal(creates().length, 1);
  });

  it('two sends at once post each record once', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'thread', did: DID, armed: true, posts: [post('one 1/2'), post('two 2/2')] });
    const [a, b] = await Promise.all([
      sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() }),
      sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() }),
    ]);
    assert.equal(a.status, 'sent');
    assert.deepEqual(b, a);
    assert.equal(standin.calls.filter((c) => c.path.startsWith('/xrpc/com.atproto.repo.createRecord') && isPost(c)).length, 2);
    assert.equal(postCount(), 2);
  });

  it('starts from the saved share, not the one it was handed', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'thread', did: DID, armed: true, posts: [post('one 1/2'), post('two 2/2')] });
    await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    const before = standin.calls.length;
    const again = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() }); // `share` is stale: no cids
    assert.equal(again.status, 'sent');
    assert.deepEqual(standin.calls.slice(before), []);
  });

  it('a duplicate answered as a plain error still counts as sent', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hello')] });
    const made = await client.createRecord({ collection: 'app.bsky.feed.post', rkey: share.posts[0].rkey, record: { $type: 'app.bsky.feed.post', text: 'hello', createdAt: NOW().toISOString() } });
    // The record appears between VP's check and its create; this PDS answers a generic 400.
    const realGet = client.getRecord;
    let gets = 0;
    client.getRecord = async (a) => { gets += 1; return gets === 1 ? null : realGet(a); };
    standin.failNext('createRecord', { status: 400, error: 'InvalidRequest' });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.posts[0].cid, made.cid);
  });

  it('a plain error for a record that does not exist fails the share', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hello')] });
    standin.failNext('createRecord', { status: 400, error: 'InvalidRequest' });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /InvalidRequest/);
    assert.equal(standin.records.size, 0);
  });

  it('a post that already exists is not uploaded again', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('cat', { images: [{ src: '/media/cat.png', alt: 'A cat' }] })] });
    await client.createRecord({ collection: 'app.bsky.feed.post', rkey: share.posts[0].rkey, record: { $type: 'app.bsky.feed.post', text: 'cat', createdAt: NOW().toISOString() } });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(standin.blobs.size, 0);
  });

  it('an unresolved mention stays plain text', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hi @nobody.example and @tester.test')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    const r = record(done.posts[0]);
    assert.equal(r.text, 'hi @nobody.example and @tester.test');
    const mentions = (r.facets || []).filter((f) => f.features[0].$type === 'app.bsky.richtext.facet#mention');
    assert.equal(mentions.length, 1);
    assert.equal(mentions[0].features[0].did, DID);
  });

  it('a share for another account is not sent', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: 'did:plc:someoneelse0000000000000', armed: true, posts: [post('hi')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /different Bluesky account/);
    assert.equal(standin.records.size, 0);
  });

  it('images are fitted to 1,000,000 bytes and keep their alt text', async () => {
    const client = await setup();
    const big = new Uint8Array(1_500_000).fill(7);
    const runs = [];
    const run = async (cmd, args) => {
      runs.push([cmd, ...args]);
      writeFileSync(args[args.indexOf('--out') + 1], new Uint8Array(400_000).fill(9));
    };
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('a cat', { images: [{ src: '/media/cat.png', alt: 'A cat' }] })] });
    const read = [];
    const readMedia = async (src) => { read.push(src); return { bytes: big, mimeType: 'image/png' }; };
    const done = await sendShare({ db, share, client, readMedia, fitImage: (b, m) => fitForBluesky(b, m, { run }), now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.deepEqual(read, ['/media/cat.png']);
    assert.equal(runs.length, 1);
    const embed = record(done.posts[0]).embed;
    assert.equal(embed.$type, 'app.bsky.embed.images');
    assert.equal(embed.images[0].alt, 'A cat');
    assert.equal(embed.images[0].image.mimeType, 'image/jpeg');
    assert.equal(embed.images[0].image.size, 400_000);
    assert.equal(standin.blobs.get(embed.images[0].image.ref.$link).length, 400_000);
  });

  it('a card carries its image as a thumb', async () => {
    const client = await setup();
    const card = { uri: 'https://example.com/notes/x/', title: 'X', description: 'About x', image: '/media/x.jpg' };
    const share = createShare(db, {
      docId: 'd', kind: 'card', did: DID, armed: true,
      posts: [post('New post', { card }), post('No thumb', { card: { ...card, image: null } })],
    });
    const readMedia = async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' });
    const done = await sendShare({ db, share, client, readMedia, fitImage: keepImage, now: NOW, article: article() });
    const e1 = record(done.posts[0]).embed;
    assert.equal(e1.$type, 'app.bsky.embed.external');
    assert.equal(e1.external.uri, card.uri);
    assert.equal(e1.external.title, 'X');
    assert.equal(e1.external.description, 'About x');
    assert.equal(e1.external.thumb.size, 3);
    const e2 = record(done.posts[1]).embed;
    assert.equal(e2.external.thumb, undefined);
  });

  it('a card whose image cannot be read goes out without a thumb', async () => {
    const client = await setup();
    const card = { uri: 'https://example.com/posts/x/', title: 'X', description: '', image: 'https://elsewhere.example/x.jpg' };
    const share = createShare(db, { docId: 'd', kind: 'card', did: DID, armed: true, posts: [post('New post', { card })] });
    const readMedia = async () => { throw new Error('Only pictures in your media library can go to Bluesky.'); };
    const done = await sendShare({ db, share, client, readMedia, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    const embed = record(done.posts[0]).embed;
    assert.equal(embed.$type, 'app.bsky.embed.external');
    assert.equal(embed.external.uri, card.uri);
    assert.equal(embed.external.thumb, undefined);
  });
});

describe('fitForBluesky', () => {
  it('returns small images as they are', async () => {
    const bytes = new Uint8Array(1_000_000);
    const out = await fitForBluesky(bytes, 'image/png', { run: async () => { throw new Error('should not run'); } });
    assert.equal(out.bytes, bytes);
    assert.equal(out.mimeType, 'image/png');
  });

  it('steps the size and quality down until it fits', async () => {
    const runs = [];
    const run = async (cmd, args) => {
      assert.equal(cmd, 'sips');
      assert.match(args[8], /\.png$/);
      assert.deepEqual([args[0], args[2], args[3], args[4], args[5], args[6]], ['-Z', '-s', 'format', 'jpeg', '-s', 'formatOptions']);
      runs.push([args[1], args[7]]);
      const fits = args[1] === '1600' && args[7] === '70';
      writeFileSync(args[args.indexOf('--out') + 1], new Uint8Array(fits ? 900_000 : 1_200_000));
    };
    const out = await fitForBluesky(new Uint8Array(3_000_000), 'image/png', { run });
    assert.equal(out.bytes.length, 900_000);
    assert.equal(out.mimeType, 'image/jpeg');
    assert.deepEqual(runs, [['2000', '80'], ['2000', '70'], ['1600', '80'], ['1600', '70']]);
  });

  it('gives up when it never fits', async () => {
    const run = async (cmd, args) => { writeFileSync(args[args.indexOf('--out') + 1], new Uint8Array(1_000_001)); };
    await assert.rejects(fitForBluesky(new Uint8Array(2_000_000), 'image/jpeg', { run }), /Image too large for Bluesky/);
  });
});

describe('bluesky sender: standard.site records', () => {
  let standin;
  let db;
  let siteDir;
  afterEach(async () => {
    if (standin) await standin.close();
    standin = null;
    if (db) db.close();
    db = null;
    if (siteDir) rmSync(siteDir, { recursive: true, force: true });
    siteDir = null;
  });

  async function setup({ publication = PUB_URI } = {}) {
    standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
    db = new Database(':memory:');
    migrate(db);
    siteDir = makeSite(publication);
    return createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: standin.fetch });
  }
  const article = (extra = {}) => articleIn(siteDir, {
    doc: { meta: { title: 'Hello', description: 'About hello', tags: ['one'], published: '2026-12-01T09:00:00.000Z', image: '/media/x.jpg' }, blocks: [] },
    ...extra,
  });
  const smallImage = async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' });
  const card = { uri: 'https://example.com/posts/hello/', title: 'Hello', description: 'About hello', image: '/media/x.jpg' };
  const cardShare = () => createShare(db, { docId: 'd', kind: 'card', did: DID, armed: true, posts: [post('New post', { card })] });
  const docUri = (share) => `at://${DID}/site.standard.document/${share.docRkey}`;
  /** Successful repo writes, as "op collection". */
  const writes = () => standin.calls
    .filter((c) => /repo\.(createRecord|putRecord)/.test(c.path) && c.status === 200)
    .map((c) => `${c.path.split('.').pop()} ${c.body.collection}`);
  const standardCalls = () => standin.calls.filter((c) => /site\.standard/.test(c.path) || /site\.standard/.test(JSON.stringify(c.body || '')));

  it('a card share writes publication, document, card, then links the document', async () => {
    const client = await setup();
    const share = cardShare();
    const done = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    assert.equal(done.error, null);
    assert.deepEqual(writes(), [
      'createRecord site.standard.publication',
      'createRecord site.standard.document',
      'createRecord app.bsky.feed.post',
      'putRecord site.standard.document',
    ]);
    const pub = standin.records.get(PUB_URI);
    assert.deepEqual(pub, { $type: 'site.standard.publication', url: 'https://example.com', name: 'Example', description: 'An example site', preferences: { showInDiscover: true } });
    const doc = standin.records.get(docUri(share));
    assert.equal(doc.site, PUB_URI);
    assert.equal(doc.title, 'Hello');
    assert.equal(doc.path, '/posts/hello/');
    assert.equal(doc.description, 'About hello');
    assert.equal(doc.publishedAt, '2026-12-01T09:00:00.000Z');
    assert.deepEqual(doc.tags, ['one']);
    assert.equal(doc.textContent, 'Hello, world.');
    assert.equal(doc.coverImage.size, 3);
    assert.deepEqual(doc.bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
    // The document went out without the ref first.
    const firstDoc = standin.calls.find((c) => c.path.endsWith('createRecord') && c.body.collection === 'site.standard.document');
    assert.equal(firstDoc.body.record.bskyPostRef, undefined);
  });

  it('a thread links its first post', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'thread', did: DID, armed: true, posts: [post('one 1/2', { card: { ...card, image: null } }), post('two 2/2')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article({ doc: { meta: { title: 'Hello' }, blocks: [] } }) });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    const doc = standin.records.get(docUri(share));
    assert.deepEqual(doc.bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
    assert.equal(doc.coverImage, undefined);
  });

  it('a short share writes no standard records', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hello')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'none');
    assert.deepEqual(standardCalls(), []);
    assert.equal(standin.records.size, 1);
  });

  it('a second share does not write a second publication', async () => {
    const client = await setup();
    const a = await sendShare({ db, share: cardShare(), client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    const second = createShare(db, { docId: 'd2', kind: 'card', did: DID, armed: true, posts: [post('Another', { card })] });
    const b = await sendShare({ db, share: second, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article({ pagePath: '/posts/two/' }) });
    assert.equal(a.docStatus, 'linked');
    assert.equal(b.docStatus, 'linked');
    assert.equal(writes().filter((w) => w.endsWith('site.standard.publication')).length, 1);
    assert.equal(standin.calls.filter((c) => c.path.endsWith('createRecord') && c.body.collection === 'site.standard.publication').length, 1);
    assert.equal(standin.records.get(docUri(second)).site, PUB_URI);
    assert.equal([...standin.records.keys()].filter((u) => u.includes('site.standard.publication')).length, 1);
  });

  it('a failed document write sends no post', async () => {
    const client = await setup();
    const share = cardShare();
    standin.failNext('createRecord', { when: (b) => b.collection === 'site.standard.document' });
    const done = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /InternalServerError/);
    assert.equal(done.posts[0].cid, null);
    assert.equal(done.docStatus, 'reserved');
    assert.equal([...standin.records.keys()].filter((u) => u.includes('app.bsky.feed.post')).length, 0);
    // Sending again writes it and sends the card.
    const again = await sendShare({ db, share: done, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(again.status, 'sent');
    assert.equal(again.docStatus, 'linked');
  });

  it('a failed link leaves the share sent and the article failed', async () => {
    const client = await setup();
    const share = cardShare();
    standin.failNext('putRecord', { when: (b) => b.collection === 'site.standard.document' });
    const done = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.sentAt, NOW().toISOString());
    assert.ok(done.posts[0].cid);
    assert.equal(done.docStatus, 'failed');
    assert.match(done.error, /InternalServerError/);
    assert.equal(standin.records.get(docUri(share)).bskyPostRef, undefined);
  });

  it('a crash before the link leaves the share sent with its article record missing', async () => {
    const client = await setup();
    const share = cardShare();
    let atLink = null;
    const realPut = client.putRecord;
    client.putRecord = async (a) => {
      if (a.collection === 'site.standard.document') {
        atLink = getShare(db, share.id); // what a crash right now would leave saved
        throw new Error('VP quit');
      }
      return realPut(a);
    };
    await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(atLink.status, 'sent');
    assert.ok(atLink.posts[0].cid);
    assert.equal(atLink.docStatus, 'failed');
    assert.equal(atLink.error, 'Article record not linked yet');
    // Retry from that saved state links it.
    client.putRecord = realPut;
    const done = await writeArticle({ db, share: atLink, client, deps: { readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() } });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    assert.equal(done.error, null);
    assert.deepEqual(standin.records.get(docUri(share)).bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
  });

  it('the link keeps a change made to the document since it was read', async () => {
    const client = await setup();
    const share = cardShare();
    const realGet = client.getRecord;
    let docReads = 0;
    client.getRecord = async (a) => {
      const found = await realGet(a);
      if (a.collection === 'site.standard.document' && found) {
        docReads += 1;
        // Edited elsewhere just after the link step read it.
        if (docReads === 1) await client.putRecord({ collection: a.collection, rkey: a.rkey, record: { ...found.value, title: 'Edited elsewhere' } });
      }
      return found;
    };
    const done = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    const links = standin.calls.filter((c) => c.path.endsWith('putRecord') && c.body.collection === 'site.standard.document' && c.body.record.bskyPostRef);
    assert.equal(links.length, 2);
    assert.ok(links[0].body.swapRecord);
    assert.equal(links[0].status, 400);
    assert.equal(links[1].status, 200);
    const doc = standin.records.get(docUri(share));
    assert.equal(doc.title, 'Edited elsewhere');
    assert.deepEqual(doc.bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
  });

  it('sending again after a crash makes no duplicates', async () => {
    const client = await setup();
    const share = cardShare();
    // A send wrote both records, then VP quit before saving anything.
    await client.createRecord({ collection: 'site.standard.publication', rkey: PUB_RKEY, record: { $type: 'site.standard.publication', url: 'https://example.com', name: 'Example' } });
    await client.createRecord({ collection: 'site.standard.document', rkey: share.docRkey, record: { $type: 'site.standard.document', site: PUB_URI, title: 'Hello', path: '/posts/hello/', publishedAt: NOW().toISOString() } });
    const before = standin.calls.length;
    const done = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    const later = standin.calls.slice(before);
    assert.deepEqual(later.filter((c) => c.path.endsWith('createRecord')).map((c) => c.body.collection), ['app.bsky.feed.post']);
    assert.equal(standin.records.size, 3);
    assert.deepEqual(standin.records.get(docUri(share)).bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
  });

  it('writeArticle retries only the record', async () => {
    const client = await setup();
    const share = cardShare();
    standin.failNext('putRecord', { when: (b) => b.collection === 'site.standard.document' });
    const failed = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(failed.docStatus, 'failed');
    const before = standin.calls.length;
    const done = await writeArticle({ db, share: failed, client, deps: { readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() } });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    assert.equal(done.error, null);
    const later = standin.calls.slice(before);
    const touchesPosts = (c) => (c.body && c.body.collection === 'app.bsky.feed.post') || c.path.includes('collection=app.bsky.feed.post');
    assert.deepEqual(later.filter(touchesPosts), []);
    assert.deepEqual(later.filter((c) => /createRecord|deleteRecord/.test(c.path)), []);
    assert.deepEqual(standin.records.get(docUri(share)).bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
  });

  it('writeArticle writes again the record of a sent share whose record was deleted, and no other', async () => {
    const client = await setup();
    const share = cardShare();
    const sent = await sendShare({ db, share, client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    await client.deleteRecord({ collection: 'site.standard.document', rkey: sent.docRkey });
    const gone = updateShare(db, sent.id, { docStatus: 'deleted' });
    const done = await writeArticle({ db, share: gone, client, deps: { readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() } });
    assert.equal(done.docStatus, 'linked');
    assert.deepEqual(standin.records.get(docUri(share)).bskyPostRef, { uri: done.posts[0].uri, cid: done.posts[0].cid });
    const dropped = updateShare(db, sent.id, { status: 'dropped', docStatus: 'deleted' });
    await assert.rejects(writeArticle({ db, share: dropped, client, deps: { readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() } }), /no article record/);
  });

  it('cover image over 1 MB that won\'t fit is left out', async () => {
    const client = await setup();
    const share = cardShare();
    const big = async () => ({ bytes: new Uint8Array(2_000_000), mimeType: 'image/jpeg' });
    const run = async (cmd, args) => { writeFileSync(args[args.indexOf('--out') + 1], new Uint8Array(1_000_001)); };
    const done = await sendShare({ db, share, client, readMedia: big, fitImage: (b, m) => fitForBluesky(b, m, { run }), now: NOW, article: article() });
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    const doc = standin.records.get(docUri(share));
    assert.equal(doc.coverImage, undefined);
    assert.equal(standin.blobs.size, 0);
  });

  it('a site file with no publication fails the share and sends nothing', async () => {
    const client = await setup({ publication: null });
    const done = await sendShare({ db, share: cardShare(), client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /no standard\.site publication/);
    assert.equal(standin.records.size, 0);
  });

  it('a publication in another account fails the share and sends nothing', async () => {
    const client = await setup({ publication: `at://did:plc:someoneelse0000000000000/site.standard.publication/${PUB_RKEY}` });
    const done = await sendShare({ db, share: cardShare(), client, readMedia: smallImage, fitImage: keepImage, now: NOW, article: article() });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /different Bluesky account/);
    assert.equal(standin.records.size, 0);
  });

  it('a card sent without the article details fails and sends nothing', async () => {
    const client = await setup();
    const done = await sendShare({ db, share: cardShare(), client, readMedia: smallImage, fitImage: keepImage, now: NOW });
    assert.equal(done.status, 'failed');
    assert.match(done.error, /article/);
    assert.equal(standin.records.size, 0);
  });
});
