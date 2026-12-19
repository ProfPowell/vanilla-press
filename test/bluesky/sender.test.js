import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createShare, getShare } from '../../src/bluesky/shares.js';
import { sendShare } from '../../src/bluesky/sender.js';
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

describe('bluesky sender', () => {
  let standin;
  let db;
  afterEach(async () => {
    if (standin) await standin.close();
    standin = null;
    if (db) db.close();
    db = null;
  });

  async function setup() {
    standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
    db = new Database(':memory:');
    migrate(db);
    const client = await createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: standin.fetch });
    return client;
  }
  const record = (p) => standin.records.get(p.uri);
  const creates = () => standin.calls.filter((c) => c.path.startsWith('/xrpc/com.atproto.repo.createRecord') && c.status === 200);

  it('sends a thread with reply references and facets', async () => {
    const client = await setup();
    const share = createShare(db, {
      docId: 'd', kind: 'thread', did: DID, armed: true,
      posts: [post('First, see https://example.com/a 1/3'), post('Second 1/3 #notes'), post('Third — café 日本 @tester.test 3/3')],
    });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW });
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
    const first = await sendShare({ db, share, client, readMedia: noMedia, now: NOW });
    assert.equal(first.status, 'failed');
    assert.ok(first.error);
    assert.ok(first.posts[0].cid);
    assert.equal(first.posts[1].cid, null);
    assert.deepEqual(getShare(db, share.id), first);
    const second = await sendShare({ db, share: getShare(db, share.id), client, readMedia: noMedia, now: NOW });
    assert.equal(second.status, 'sent');
    assert.equal(second.error, null);
    assert.equal(standin.records.size, 3);
    assert.equal(creates().length, 3);
    assert.equal(second.posts[0].cid, first.posts[0].cid);
    assert.equal(record(second.posts[1]).reply.root.uri, share.posts[0].uri);
    // A third send has nothing to do.
    const third = await sendShare({ db, share: second, client, readMedia: noMedia, now: NOW });
    assert.equal(third.status, 'sent');
    assert.equal(standin.records.size, 3);
  });

  it('a post that already exists counts as sent', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hello')] });
    // As if a send got through but the answer was lost before VP saved it.
    const made = await client.createRecord({ collection: 'app.bsky.feed.post', rkey: share.posts[0].rkey, record: { $type: 'app.bsky.feed.post', text: 'hello', createdAt: NOW().toISOString() } });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW });
    assert.equal(done.status, 'sent');
    assert.equal(done.posts[0].cid, made.cid);
    assert.equal(standin.records.size, 1);
    assert.equal(creates().length, 1);
  });

  it('an unresolved mention stays plain text', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: DID, armed: true, posts: [post('hi @nobody.example and @tester.test')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW });
    const r = record(done.posts[0]);
    assert.equal(r.text, 'hi @nobody.example and @tester.test');
    const mentions = (r.facets || []).filter((f) => f.features[0].$type === 'app.bsky.richtext.facet#mention');
    assert.equal(mentions.length, 1);
    assert.equal(mentions[0].features[0].did, DID);
  });

  it('a share for another account is not sent', async () => {
    const client = await setup();
    const share = createShare(db, { docId: 'd', kind: 'short', did: 'did:plc:someoneelse0000000000000', armed: true, posts: [post('hi')] });
    const done = await sendShare({ db, share, client, readMedia: noMedia, now: NOW });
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
    const done = await sendShare({ db, share, client, readMedia, fitImage: (b, m) => fitForBluesky(b, m, { run }), now: NOW });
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
    const done = await sendShare({ db, share, client, readMedia, fitImage: keepImage, now: NOW });
    const e1 = record(done.posts[0]).embed;
    assert.equal(e1.$type, 'app.bsky.embed.external');
    assert.equal(e1.external.uri, card.uri);
    assert.equal(e1.external.title, 'X');
    assert.equal(e1.external.description, 'About x');
    assert.equal(e1.external.thumb.size, 3);
    const e2 = record(done.posts[1]).embed;
    assert.equal(e2.external.thumb, undefined);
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
