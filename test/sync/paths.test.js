import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collectionOutput, outputPaths, postUrlPath, newShortPostSlug, isValidAddress, pageAddress, HOME_SLUG } from '../../src/sync/paths.js';

const doc = (collection, slug, status) => ({ id: '1', meta: { title: 'T', slug, collection, status }, blocks: [] });

describe('collectionOutput', () => {
  it('defaults for a collection', () => {
    assert.deepEqual(collectionOutput('posts'), { path: 'posts', layout: 'post' });
  });
  it('defaults for pages', () => {
    assert.deepEqual(collectionOutput('pages'), { path: '', layout: 'page' });
  });
  it('config override wins', () => {
    assert.deepEqual(collectionOutput('posts', { posts: { path: 'blog', layout: 'article' } }), { path: 'blog', layout: 'article' });
  });
});

describe('outputPaths', () => {
  it('published post', () => {
    assert.deepEqual(outputPaths(doc('posts', 'hello', 'published')), { json: 'content/posts/hello.json', html: 'src/posts/hello.html' });
  });
  it('published page', () => {
    assert.deepEqual(outputPaths(doc('pages', 'about', 'published')), { json: 'content/pages/about.json', html: 'src/about/index.html' });
  });
  it('draft and archived have no html', () => {
    assert.equal(outputPaths(doc('posts', 'h', 'draft')).html, null);
    assert.equal(outputPaths(doc('posts', 'h', 'archived')).html, null);
    assert.equal(outputPaths(doc('posts', 'h', 'draft')).json, 'content/posts/h.json');
  });
  it('config override changes html path', () => {
    assert.equal(outputPaths(doc('posts', 'h', 'published'), { posts: { path: 'blog', layout: 'post' } }).html, 'src/blog/h.html');
  });
});

describe('postUrlPath', () => {
  it('postUrlPath gives the page URL', () => {
    assert.equal(postUrlPath(doc('posts', 'hello', 'published')), '/posts/hello/');
    assert.equal(postUrlPath(doc('pages', 'hello', 'published')), '/hello/');
    assert.equal(postUrlPath(doc('posts', 'hello', 'published'), { posts: { path: '/blog/' } }), '/blog/hello/');
    assert.equal(postUrlPath(doc('notes', 'n1', 'draft'), { notes: { path: 'a/b' } }), '/a/b/n1/');
  });
});

describe('notes collection', () => {
  it('notes collection builds to src/notes/<slug>.html with layout note', () => {
    assert.deepEqual(collectionOutput('notes'), { path: 'notes', layout: 'note' });
    assert.equal(outputPaths(doc('notes', 'n-1', 'published')).html, 'src/notes/n-1.html');
  });
  it('newShortPostSlug is n-YYYYMMDD-HHMMSS in UTC', () => {
    assert.equal(newShortPostSlug(new Date('2026-12-19T18:30:05Z')), 'n-20261219-183005');
  });
});

describe('page addresses', () => {
  it('outputPaths for pages', () => {
    assert.deepEqual(outputPaths(doc('pages', 'index', 'published')), { json: 'content/pages/index.json', html: 'src/index.html' });
    assert.equal(outputPaths(doc('pages', 'about', 'published')).html, 'src/about/index.html');
    assert.deepEqual(outputPaths(doc('pages', 'node-tutorial/03-express-basics', 'published')), {
      json: 'content/pages/node-tutorial--03-express-basics.json',
      html: 'src/node-tutorial/03-express-basics/index.html',
    });
    assert.equal(outputPaths(doc('pages', 'about', 'draft')).html, null);
  });
  it('postUrlPath for pages and posts', () => {
    assert.equal(postUrlPath(doc('pages', 'index', 'published')), '/');
    assert.equal(postUrlPath(doc('pages', 'a/b', 'published')), '/a/b/');
    assert.equal(postUrlPath(doc('posts', 'hello', 'published')), '/posts/hello/');
    assert.equal(outputPaths(doc('posts', 'hello', 'published')).html, 'src/posts/hello.html');
  });
  it('pageAddress and HOME_SLUG', () => {
    assert.equal(HOME_SLUG, 'index');
    assert.equal(pageAddress('index'), '');
    assert.equal(pageAddress('a/b'), 'a/b');
  });
  it('isValidAddress', () => {
    for (const ok of ['index', 'about', 'a/b.c/d_e', 'a/b/c/d/e/f/g/h']) assert.equal(isValidAddress(ok), true, ok);
    const bad = ['', 'a//b', '../x', '.x', 'a/index', 'A', 'a--b', 'a/b/c/d/e/f/g/h/i', 'a'.repeat(81), '-a', 'a/', '/a', 'a\\b', 'a/../b', 5, null];
    for (const b of bad) assert.equal(isValidAddress(b), false, String(b));
    assert.equal(isValidAddress('a'.repeat(80)), true);
  });
});
