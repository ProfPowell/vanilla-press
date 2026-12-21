import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLICATION_COLLECTION, DOCUMENT_COLLECTION, publicationRecord, documentRecord,
} from '../../src/bluesky/standard.js';

const PUB = 'at://did:plc:testdid1234567890abcdef/site.standard.publication/3kabcdefghijk';
const NOW = '2026-12-20T10:00:00.000Z';
const doc = (meta = {}) => ({ meta: { title: 'Hello', description: 'A summary', tags: ['a', 'b'], published: '2026-12-02T00:00:00.000Z', date: '2026-12-01T00:00:00.000Z', ...meta }, blocks: [] });

describe('standard.site record builders', () => {
  it('publication has url, name and discover on', () => {
    assert.equal(PUBLICATION_COLLECTION, 'site.standard.publication');
    assert.deepEqual(publicationRecord({ url: 'https://example.com', name: 'Site', description: 'About' }), {
      $type: 'site.standard.publication', url: 'https://example.com', name: 'Site', description: 'About',
      preferences: { showInDiscover: true },
    });
  });

  it('publication omits an empty description', () => {
    const r = publicationRecord({ url: 'https://example.com', name: 'Site', description: '' });
    assert.equal('description' in r, false);
    assert.equal('icon' in r, false);
  });

  it('document carries site, title, path, text and tags', () => {
    assert.equal(DOCUMENT_COLLECTION, 'site.standard.document');
    const r = documentRecord({ publicationUri: PUB, doc: doc(), path: '/posts/hello/', text: 'Body', now: NOW });
    assert.deepEqual(r, {
      $type: 'site.standard.document', site: PUB, title: 'Hello', path: '/posts/hello/',
      description: 'A summary', publishedAt: '2026-12-02T00:00:00.000Z', tags: ['a', 'b'], textContent: 'Body',
    });
  });

  it('document has bskyPostRef only when given', () => {
    const base = { publicationUri: PUB, doc: doc(), path: '/p/', text: 'T', now: NOW };
    assert.equal('bskyPostRef' in documentRecord(base), false);
    const ref = { uri: 'at://x/app.bsky.feed.post/1', cid: 'bafy' };
    assert.deepEqual(documentRecord({ ...base, postRef: ref }).bskyPostRef, ref);
  });

  it('document sets updatedAt only on update', () => {
    const base = { publicationUri: PUB, doc: doc(), path: '/p/', text: 'T', now: NOW };
    assert.equal('updatedAt' in documentRecord(base), false);
    assert.equal(documentRecord({ ...base, updated: true }).updatedAt, NOW);
  });

  it('document omits description when the post has none', () => {
    const r = documentRecord({ publicationUri: PUB, doc: doc({ description: '' }), path: '/p/', text: 'T', now: NOW });
    assert.equal('description' in r, false);
  });

  it('document falls back to description, created, then now; includes coverImage', () => {
    const d = { meta: { title: 'T', description: 'D', created: '2026-01-01T00:00:00.000Z' } };
    const img = { $type: 'blob', ref: { $link: 'x' }, mimeType: 'image/jpeg', size: 10 };
    const r = documentRecord({ publicationUri: PUB, doc: d, path: '/p/', text: 'T', coverImage: img, now: NOW });
    assert.equal(r.description, 'D');
    assert.equal(r.publishedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(r.coverImage, img);
    assert.equal('tags' in r, false);
    assert.equal(documentRecord({ publicationUri: PUB, doc: { meta: { title: 'T' } }, path: '/p/', text: '', now: NOW }).publishedAt, NOW);
  });

  it('document ignores meta.summary and prefers published over date', () => {
    const r = documentRecord({ publicationUri: PUB, doc: doc({ description: undefined, summary: 'S' }), path: '/p/', text: 'T', now: NOW });
    assert.equal('description' in r, false);
  });

  it('updatedAt uses meta.updated when present', () => {
    const r = documentRecord({ publicationUri: PUB, doc: doc({ updated: '2026-12-10' }), path: '/p/', text: 'T', now: NOW, updated: true });
    assert.equal(r.updatedAt, '2026-12-10T00:00:00.000Z');
  });

  it('dates are normalised to full ISO datetimes', () => {
    const r = documentRecord({ publicationUri: PUB, doc: doc({ published: undefined, date: '2026-12-01' }), path: '/p/', text: 'T', now: NOW });
    assert.equal(r.publishedAt, '2026-12-01T00:00:00.000Z');
  });

  it('tags lose a leading # and empties are dropped', () => {
    const r = documentRecord({ publicationUri: PUB, doc: doc({ tags: ['#a', ' ', '', 'b'] }), path: '/p/', text: 'T', now: NOW });
    assert.deepEqual(r.tags, ['a', 'b']);
    assert.equal('tags' in documentRecord({ publicationUri: PUB, doc: doc({ tags: ['#', ''] }), path: '/p/', text: 'T', now: NOW }), false);
  });

  it('document clamps title, description and tags to lexicon limits', () => {
    const r = documentRecord({
      publicationUri: PUB, path: '/p/', text: 'T', now: NOW,
      doc: doc({ title: 'a'.repeat(600), description: 'b'.repeat(3100), tags: ['c'.repeat(200)] }),
    });
    assert.equal([...r.title].length, 500);
    assert.equal([...r.description].length, 3000);
    assert.equal([...r.tags[0]].length, 128);
  });

  it('title is clamped by grapheme and under 5000 bytes', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'; // 1 grapheme, 25 bytes
    const r = documentRecord({ publicationUri: PUB, path: '/p/', text: 'T', now: NOW, doc: doc({ title: family.repeat(300) }) });
    assert.ok(new TextEncoder().encode(r.title).length <= 5000);
    assert.ok([...new Intl.Segmenter().segment(r.title)].length <= 500);
    assert.ok(r.title.length > 0);
  });

  it('publication clamps name and description and trims a trailing slash from url', () => {
    const r = publicationRecord({ url: 'https://example.com/', name: 'n'.repeat(600), description: 'd'.repeat(3100) });
    assert.equal(r.url, 'https://example.com');
    assert.equal([...r.name].length, 500);
    assert.equal([...r.description].length, 3000);
  });
  it('textContent is clamped to 100,000 UTF-8 bytes without splitting a grapheme', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'; // 1 grapheme, 25 bytes
    const text = 'a' + family.repeat(4001); // 100,026 bytes: the last family goes whole
    const r = documentRecord({ publicationUri: PUB, doc: doc(), path: '/p/', text, now: NOW });
    const bytes = new TextEncoder().encode(r.textContent).length;
    assert.ok(bytes <= 100000, `${bytes} bytes`);
    assert.equal(r.textContent, 'a' + family.repeat(3999));
    const short = documentRecord({ publicationUri: PUB, doc: doc(), path: '/p/', text: 'Body', now: NOW });
    assert.equal(short.textContent, 'Body');
  });
});
