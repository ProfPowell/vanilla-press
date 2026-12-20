import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLICATION_COLLECTION, DOCUMENT_COLLECTION, publicationRecord, documentRecord,
} from '../../src/bluesky/standard.js';

const PUB = 'at://did:plc:testdid1234567890abcdef/site.standard.publication/3kabcdefghijk';
const NOW = '2026-12-20T10:00:00.000Z';
const doc = (meta = {}) => ({ meta: { title: 'Hello', summary: 'A summary', tags: ['a', 'b'], date: '2026-12-01T00:00:00.000Z', ...meta }, blocks: [] });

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
      description: 'A summary', publishedAt: '2026-12-01T00:00:00.000Z', tags: ['a', 'b'], textContent: 'Body',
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
    const r = documentRecord({ publicationUri: PUB, doc: doc({ summary: '', description: '' }), path: '/p/', text: 'T', now: NOW });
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
});
