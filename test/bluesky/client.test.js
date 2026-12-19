import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { newTid } from '../../src/bluesky/tid.js';
import { createBlueskyClient, BlueskyError } from '../../src/bluesky/client.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';

const HANDLE = 'tester.test';
const DID = 'did:plc:testdid1234567890abcdef';
const PASSWORD = 'abcd-efgh-ijkl-mnop';

describe('newTid', () => {
  it('is 13 sortable characters', () => {
    const a = newTid(1_700_000_000_000_000, 1);
    const b = newTid(1_700_000_000_000_001, 1);
    assert.match(a, /^[2-7a-z]{13}$/);
    assert.ok(a < b);
  });
  it('is unique and increasing when called with no arguments', () => {
    const ids = Array.from({ length: 50 }, () => newTid());
    assert.equal(new Set(ids).size, 50);
    assert.deepEqual([...ids].sort(), ids);
  });
});

describe('bluesky client', () => {
  let standin;
  afterEach(async () => { if (standin) await standin.close(); standin = null; });

  async function start() {
    standin = await startBlueskyStandin({ handle: HANDLE, did: DID, password: PASSWORD });
    return standin;
  }
  const connect = (s, extra = {}) => createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: s.fetch, ...extra });

  it('signs in and finds the PDS from the DID document', async () => {
    const s = await start();
    const client = await connect(s);
    assert.equal(client.did, DID);
    assert.equal(client.handle, HANDLE);
    assert.equal(client.pds, s.url);
  });

  it('a wrong password is AuthFailed', async () => {
    const s = await start();
    await assert.rejects(
      createBlueskyClient({ handle: HANDLE, appPassword: 'nope', fetch: s.fetch }),
      (e) => e instanceof BlueskyError && e.code === 'AuthFailed',
    );
  });

  it('creates, reads, replaces and deletes a record', async () => {
    const s = await start();
    const c = await connect(s);
    const rkey = newTid();
    const made = await c.createRecord({ collection: 'app.bsky.feed.post', rkey, record: { text: 'hi' } });
    assert.equal(made.uri, `at://${DID}/app.bsky.feed.post/${rkey}`);
    assert.ok(made.cid);
    const got = await c.getRecord({ collection: 'app.bsky.feed.post', rkey });
    assert.equal(got.value.text, 'hi');
    assert.equal(got.cid, made.cid);
    const put = await c.putRecord({ collection: 'app.bsky.feed.post', rkey, record: { text: 'hello' }, swapRecord: made.cid });
    assert.notEqual(put.cid, made.cid);
    await c.deleteRecord({ collection: 'app.bsky.feed.post', rkey });
    assert.equal(await c.getRecord({ collection: 'app.bsky.feed.post', rkey }), null);
    assert.equal(s.records.size, 0);
  });

  it('createRecord with a used rkey is RecordExists', async () => {
    const s = await start();
    const c = await connect(s);
    const args = { collection: 'app.bsky.feed.post', rkey: 'abc', record: { text: 'x' } };
    await c.createRecord(args);
    await assert.rejects(c.createRecord(args), (e) => e instanceof BlueskyError && e.code === 'RecordExists');
  });

  it('a real PDS answering InvalidRequest "already exists" is RecordExists too', async () => {
    const s = await start();
    const c = await connect({ fetch: async (url, init) => {
      if (String(url).includes('createRecord')) {
        return new Response(JSON.stringify({ error: 'InvalidRequest', message: 'Record already exists' }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return s.fetch(url, init);
    } });
    await assert.rejects(c.createRecord({ collection: 'a.b.c', rkey: 'k', record: {} }), (e) => e.code === 'RecordExists');
  });

  it('putRecord with a stale swapRecord is refused', async () => {
    const s = await start();
    const c = await connect(s);
    const made = await c.createRecord({ collection: 'app.bsky.feed.post', rkey: 'k1', record: { text: 'a' } });
    await c.putRecord({ collection: 'app.bsky.feed.post', rkey: 'k1', record: { text: 'b' } });
    await assert.rejects(
      c.putRecord({ collection: 'app.bsky.feed.post', rkey: 'k1', record: { text: 'c' }, swapRecord: made.cid }),
      (e) => e.code === 'Other' && /swap/i.test(e.message),
    );
  });

  it('getRecord of a missing record is null', async () => {
    const s = await start();
    const c = await connect(s);
    assert.equal(await c.getRecord({ collection: 'app.bsky.feed.post', rkey: 'missing' }), null);
  });

  it('deleting a missing record is not an error', async () => {
    const s = await start();
    const c = await connect(s);
    await c.deleteRecord({ collection: 'app.bsky.feed.post', rkey: 'missing' });
  });

  it('uploads a blob', async () => {
    const s = await start();
    const c = await connect(s);
    const blob = await c.uploadBlob(new Uint8Array([1, 2, 3]), 'image/png');
    assert.equal(blob.$type, 'blob');
    assert.equal(blob.mimeType, 'image/png');
    assert.equal(blob.size, 3);
  });

  it('resolves a handle, and null for an unknown one', async () => {
    const s = await start();
    const c = await connect(s);
    assert.equal(await c.resolveHandle(HANDLE), DID);
    assert.equal(await c.resolveHandle('nobody.test'), null);
  });

  it('refreshes an expired session once and retries', async () => {
    const s = await start();
    const c = await connect(s);
    s.expireAccessTokens();
    const made = await c.createRecord({ collection: 'a.b.c', rkey: 'r1', record: {} });
    assert.ok(made.uri);
    assert.equal(s.calls.filter((x) => x.path.endsWith('refreshSession')).length, 1);
  });

  it('a network failure is Network', async () => {
    await assert.rejects(
      createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: async () => { throw new TypeError('fetch failed'); } }),
      (e) => e.code === 'Network',
    );
  });

  it('429 is RateLimited', async () => {
    const s = await start();
    const c = await connect({ fetch: async (url, init) => String(url).includes('createRecord')
      ? new Response('{}', { status: 429 }) : s.fetch(url, init) });
    await assert.rejects(c.createRecord({ collection: 'a.b.c', rkey: 'k', record: {} }), (e) => e.code === 'RateLimited');
  });

  it('works with a did:web account', async () => {
    standin = await startBlueskyStandin({ handle: HANDLE, did: 'did:web:example.test', password: PASSWORD });
    const c = await connect(standin);
    assert.equal(c.did, 'did:web:example.test');
    assert.equal(c.pds, standin.url);
  });

  it('the app password never appears in an error message', async () => {
    const s = await start();
    const c = await connect({ fetch: async (url, init) => String(url).includes('createRecord')
      ? new Response(JSON.stringify({ error: 'InternalServerError', message: `boom ${PASSWORD}` }), { status: 500 })
      : s.fetch(url, init) });
    await assert.rejects(c.createRecord({ collection: 'a.b.c', rkey: 'k', record: {} }), (e) => {
      assert.ok(!String(e).includes(PASSWORD));
      assert.ok(!JSON.stringify(e, Object.getOwnPropertyNames(e)).includes(PASSWORD));
      return e.code === 'Other';
    });
    await assert.rejects(
      createBlueskyClient({ handle: HANDLE, appPassword: PASSWORD, fetch: async () => { throw new Error(`down ${PASSWORD}`); } }),
      (e) => !String(e).includes(PASSWORD),
    );
  });

  it('records what it receives without the password', async () => {
    const s = await start();
    await connect(s);
    assert.ok(s.calls.length > 0);
    assert.ok(!JSON.stringify(s.calls).includes(PASSWORD));
  });
});
