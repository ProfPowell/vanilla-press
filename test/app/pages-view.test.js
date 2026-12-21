import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pageTree, pageRowModel, suggestAddress } from '../../app/assets/js/pages-view.js';

const page = (slug, extra = {}) => ({ id: `doc-${slug}`, meta: { title: slug, slug, collection: 'pages', status: 'draft', ...extra } });

describe('pageTree', () => {
  it('orders home first, parents before children, with a folder row for a missing parent', () => {
    const docs = [
      page('node-tutorial/02-express'), page('about'), page('index'), page('node-tutorial/01-setup'),
      { id: 'p', meta: { slug: 'a-post', collection: 'posts' } },
    ];
    const rows = pageTree(docs).map((r) => [r.address, r.depth, r.doc ? r.doc.id : null]);
    assert.deepEqual(rows, [
      ['', 0, 'doc-index'],
      ['about', 0, 'doc-about'],
      ['node-tutorial', 0, null],
      ['node-tutorial/01-setup', 1, 'doc-node-tutorial/01-setup'],
      ['node-tutorial/02-express', 1, 'doc-node-tutorial/02-express'],
    ]);
  });

  it('uses the page itself when a folder has its own page', () => {
    const rows = pageTree([page('docs/intro'), page('docs')]);
    assert.deepEqual(rows.map((r) => [r.address, r.depth, !!r.doc]), [['docs', 0, true], ['docs/intro', 1, true]]);
  });

  it('adds every missing ancestor', () => {
    const rows = pageTree([page('a/b/c')]);
    assert.deepEqual(rows.map((r) => [r.address, r.depth, !!r.doc]), [['a', 0, false], ['a/b', 1, false], ['a/b/c', 2, true]]);
  });
});

describe('pageRowModel', () => {
  it('shows home at /', () => {
    assert.deepEqual(pageRowModel(page('index', { title: 'Home', status: 'published' })),
      { title: 'Home', url: '/', layout: 'page', statusText: 'Published' });
  });
  it('shows a nested page and its layout', () => {
    const m = pageRowModel(page('a/b', { title: '', layout: 'wide' }));
    assert.deepEqual(m, { title: 'Untitled', url: '/a/b/', layout: 'wide', statusText: 'Draft' });
  });
});

describe('suggestAddress', () => {
  it('puts the title under the folder', () => {
    assert.equal(suggestAddress('Express Basics', 'node-tutorial'), 'node-tutorial/express-basics');
  });
  it('is top level without a folder', () => {
    assert.equal(suggestAddress('About Me', ''), 'about-me');
  });
  it('keeps the folder while the title is empty', () => {
    assert.equal(suggestAddress('', 'docs'), 'docs/');
    assert.equal(suggestAddress('', ''), '');
  });
});
