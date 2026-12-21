import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createShare, getShare, updateShare } from '../../src/bluesky/shares.js';
import { createShareRunner, NOT_LIVE } from '../../src/bluesky/runner.js';
import { createBlueskyClient } from '../../src/bluesky/client.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';
import { fakeClock } from '../app/git-site-fixture.js';

const HANDLE = 'tester.test';
const DID = 'did:plc:runnerdid1234567890abcd';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const card = { uri: 'https://example.com/posts/hello/', title: 'Hello', description: '', image: null };
const noMedia = async () => { throw new Error('no media expected'); };
const PUB_URI = `at://${DID}/site.standard.publication/3lpubpubpubp2`;

describe('share runner', () => {
  let standin;
  let db;
  let runner;
  let siteDir;
  afterEach(async () => {
    if (siteDir) rmSync(siteDir, { recursive: true, force: true });
    siteDir = null;
    runner?.close();
    runner = null;
    if (standin) await standin.close();
    standin = null;
    db?.close();
    db = null;
  });

  async function setup(checkLive, { shareable, openClient } = {}) {
    standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
    db = new Database(':memory:');
    migrate(db);
    const clock = fakeClock();
    const checks = [];
    siteDir = mkdtempSync(join(tmpdir(), 'vp-runner-'));
    mkdirSync(join(siteDir, 'data'));
    writeFileSync(join(siteDir, 'data', 'syndication.json'), `${JSON.stringify({ bluesky: [], standard: { publication: PUB_URI, documents: [] } }, null, 2)}\n`);
    const articles = [];
    const article = async (docId) => {
      articles.push(docId);
      return { siteDir, site: { url: 'https://example.com', name: 'Example' }, doc: { meta: { title: 'Hello' }, blocks: [] }, pagePath: '/posts/hello/', text: 'Hello.' };
    };
    runner = createShareRunner({
      article,
      db,
      openClient: openClient || (() => createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: standin.fetch })),
      checkLive: async (target) => { checks.push(target); return checkLive(checks.length); },
      readMedia: noMedia,
      intervalMs: 10_000,
      maxMs: 300_000,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      now: clock.now,
      ...(shareable ? { shareable } : {}),
    });
    const share = createShare(db, { docId: 'd1', kind: 'card', did: DID, armed: true, posts: [{ text: 'New post', images: [], card }] });
    return { clock, checks, share, articles };
  }
  const target = { url: 'https://example.com/posts/hello/', expectedText: '<h1>Hello</h1>' };

  it('sends a link card once the page is live', async () => {
    const { clock, checks, share, articles } = await setup((n) => n >= 2);
    runner.arm(share.id, target);
    await clock.advance(10_000);
    assert.equal(standin.records.size, 0);
    await clock.advance(10_000);
    await runner.idle();
    assert.equal(checks.length, 2);
    assert.deepEqual(checks[0], target);
    const record = standin.records.get(share.posts[0].uri);
    assert.equal(record.embed.$type, 'app.bsky.embed.external');
    assert.equal(record.embed.external.uri, card.uri);
    // With its article records: the publication and the linked document.
    assert.deepEqual(articles, ['d1']);
    assert.equal(standin.records.size, 3);
    const doc = standin.records.get(`at://${DID}/site.standard.document/${share.docRkey}`);
    assert.equal(doc.site, PUB_URI);
    assert.deepEqual(doc.bskyPostRef, { uri: share.posts[0].uri, cid: getShare(db, share.id).posts[0].cid });
    const done = getShare(db, share.id);
    assert.equal(done.status, 'sent');
    assert.equal(done.docStatus, 'linked');
    assert.equal(done.armed, false);
    assert.equal(clock.pending(), 0);
  });

  it('keeps the share when the page never goes live', async () => {
    const { clock, checks, share } = await setup(() => false);
    runner.arm(share.id, target);
    await clock.advance(300_000);
    await runner.idle();
    assert.ok(checks.length >= 29);
    assert.equal(standin.records.size, 0);
    const kept = getShare(db, share.id);
    assert.equal(kept.status, 'reserved');
    assert.equal(kept.armed, false);
    assert.equal(kept.error, 'The page was not live yet, so nothing was sent.');
    assert.equal(NOT_LIVE, 'The page was not live yet, so nothing was sent.');
    assert.equal(clock.pending(), 0);
  });

  it('arming again replaces the timer; a dropped share is not sent', async () => {
    const { clock, checks, share } = await setup(() => true);
    runner.arm(share.id, target);
    runner.arm(share.id, target);
    assert.equal(clock.pending(), 1);
    updateShare(db, share.id, { status: 'dropped' });
    await clock.advance(10_000);
    await runner.idle();
    assert.equal(checks.length, 0);
    assert.equal(standin.records.size, 0);
  });

  it('cancel stops the wait and disarms the share', async () => {
    const { clock, share } = await setup(() => true);
    runner.arm(share.id, target);
    assert.equal(getShare(db, share.id).armed, true);
    runner.cancel(share.id);
    assert.equal(clock.pending(), 0);
    assert.equal(getShare(db, share.id).armed, false);
    await clock.advance(20_000);
    assert.equal(standin.records.size, 0);
  });

  it('does not send for a post that is no longer public', async () => {
    let open = true;
    const { clock, share } = await setup(() => true, { shareable: (docId) => docId === 'd1' && open });
    runner.arm(share.id, target);
    open = false; // saved as friends-only meanwhile: the old public page is still live
    await clock.advance(10_000);
    await runner.idle();
    assert.equal(standin.records.size, 0);
    const kept = getShare(db, share.id);
    assert.equal(kept.status, 'reserved');
    assert.equal(kept.armed, false);
    assert.equal(kept.error, 'The post is no longer public, so nothing was sent.');
  });
  it('a share dropped while its send fails stays dropped', async () => {
    let id = null;
    const openClient = async () => {
      updateShare(db, id, { status: 'dropped', armed: false }); // Drop pressed meanwhile
      throw new Error('Bluesky was down.');
    };
    const { clock, share } = await setup(() => true, { openClient });
    id = share.id;
    runner.arm(share.id, target);
    await clock.advance(10_000);
    await runner.idle();
    const kept = getShare(db, share.id);
    assert.equal(kept.status, 'dropped');
    assert.equal(kept.armed, false);
  });
});
