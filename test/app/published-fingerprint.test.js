import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { publishedFingerprint, liveState, FINGERPRINT_META } from '../../src/app/published-fingerprint.js';

const doc = (meta = {}, blocks) => ({
  id: 'doc_a',
  meta: { title: 'Hello', slug: 'hello', collection: 'posts', status: 'draft', ...meta },
  blocks: blocks || [{ type: 'paragraph', children: [{ type: 'text', value: 'Hi.' }] }],
});

describe('publishedFingerprint', () => {
  test('same content, same fingerprint', () => {
    const a = doc();
    const b = doc({ status: 'published', updated: 'x', published: 'y', created: 'z', published_fingerprint: 'q' });
    assert.match(publishedFingerprint(a), /^[0-9a-f]{64}$/);
    assert.equal(publishedFingerprint(a), publishedFingerprint(b));
  });
  test('meta key order does not matter', () => {
    const a = doc();
    const b = { ...a, meta: Object.fromEntries(Object.entries(a.meta).reverse()) };
    assert.equal(publishedFingerprint(a), publishedFingerprint(b));
  });
  test('a block edit changes it', () => {
    const b = doc({}, [{ type: 'paragraph', children: [{ type: 'text', value: 'Hi!' }] }]);
    assert.notEqual(publishedFingerprint(doc()), publishedFingerprint(b));
  });
  test('a title edit changes it', () => {
    assert.notEqual(publishedFingerprint(doc()), publishedFingerprint(doc({ title: 'Bye' })));
  });
  test('an access change changes it', () => {
    assert.notEqual(publishedFingerprint(doc()), publishedFingerprint(doc({ access: 'friends' })));
  });
  test('regions count', () => {
    assert.notEqual(publishedFingerprint(doc()), publishedFingerprint({ ...doc(), regions: { aside: [] } }));
  });
  test('the field list', () => {
    assert.ok(FINGERPRINT_META.includes('slug') && !FINGERPRINT_META.includes('status'));
  });
});

describe('liveState', () => {
  test('draft', () => assert.equal(liveState(doc()), 'draft'));
  test('published and matching is live', () => {
    const d = doc({ status: 'published' });
    d.meta.published_fingerprint = publishedFingerprint(d);
    assert.equal(liveState(d), 'live');
  });
  test('published and different is live-changed', () => {
    const d = doc({ status: 'published', published_fingerprint: 'f'.repeat(64) });
    assert.equal(liveState(d), 'live-changed');
  });
  test('published with no fingerprint is live-changed', () => {
    assert.equal(liveState(doc({ status: 'published' })), 'live-changed');
  });
});
