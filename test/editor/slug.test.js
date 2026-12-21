import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, slugIsHandEdited, slugAfterTitleEdit, isPlaceholderSlug } from '../../editor/assets/js/slug.js';

describe('slugify', () => {
  it('gives the same slugs as the meta panel did', () => {
    assert.equal(slugify('Hello, World!'), 'hello-world');
    assert.equal(slugify('  CSS Layers: 101  '), 'css-layers-101');
    assert.equal(slugify('Café au lait'), 'caf-au-lait');
    assert.equal(slugify(''), '');
    assert.equal(slugify('---'), '');
  });
});

describe('slugIsHandEdited', () => {
  it('is true when the slug is not what the title gives', () => {
    assert.equal(slugIsHandEdited({ title: 'Hello World', slug: 'my-own' }), true);
  });
  it('is false when the slug is what the title gives, or there is none', () => {
    assert.equal(slugIsHandEdited({ title: 'Hello World', slug: 'hello-world' }), false);
    assert.equal(slugIsHandEdited({ title: 'Hello', slug: '' }), false);
    assert.equal(slugIsHandEdited({ slug: '' }), false);
  });
});

describe('isPlaceholderSlug', () => {
  it('recognizes the slug a new post gets', () => {
    assert.equal(isPlaceholderSlug('untitled'), true);
    assert.equal(isPlaceholderSlug('untitled-m3x9k2'), true);
    assert.equal(isPlaceholderSlug('untitled-thoughts-on-css'), false);
    assert.equal(isPlaceholderSlug('hello'), false);
    assert.equal(isPlaceholderSlug(undefined), false);
  });
});

describe('slugAfterTitleEdit keeps a published slug', () => {
  it('published + new title: the old slug', () => {
    const meta = { title: 'Old', slug: 'old', status: 'published' };
    assert.equal(slugAfterTitleEdit(meta, 'Brand New', { handEdited: false }), 'old');
  });
  it('draft, not hand-edited: the slugified new title', () => {
    const meta = { title: 'Old', slug: 'old', status: 'draft' };
    assert.equal(slugAfterTitleEdit(meta, 'Brand New', { handEdited: false }), 'brand-new');
  });
  it('draft, hand-edited: the old slug', () => {
    const meta = { title: 'Old', slug: 'mine', status: 'draft' };
    assert.equal(slugAfterTitleEdit(meta, 'Brand New', { handEdited: true }), 'mine');
  });
  it('a title with no slug characters keeps the current slug', () => {
    const meta = { title: 'Old', slug: 'old', status: 'draft' };
    assert.equal(slugAfterTitleEdit(meta, '', { handEdited: false }), 'old');
    assert.equal(slugAfterTitleEdit(meta, '!!!', { handEdited: false }), 'old');
  });
});

describe('a page\'s address follows its title under its current folder', () => {
  const page = (slug, extra = {}) => ({ collection: 'pages', title: 'Old', slug, status: 'draft', ...extra });

  it('unpublished, not hand-edited: the new title under the same folder', () => {
    assert.equal(slugAfterTitleEdit(page('node-tutorial/old'), 'Express Basics', { handEdited: false }), 'node-tutorial/express-basics');
    assert.equal(slugAfterTitleEdit(page('old'), 'Express Basics', { handEdited: false }), 'express-basics');
  });

  it('published or hand-edited: the address stays', () => {
    assert.equal(slugAfterTitleEdit(page('a/old', { status: 'published' }), 'New', { handEdited: false }), 'a/old');
    assert.equal(slugAfterTitleEdit(page('a/mine'), 'New', { handEdited: true }), 'a/mine');
  });

  it('the home page keeps index; a title giving index (or nothing) keeps the address', () => {
    assert.equal(slugAfterTitleEdit(page('index'), 'Welcome', { handEdited: false }), 'index');
    assert.equal(slugAfterTitleEdit(page('a/old'), 'Index', { handEdited: false }), 'a/old');
    assert.equal(slugAfterTitleEdit(page('old'), '!!!', { handEdited: false }), 'old');
  });

  it('hand-edited means the last folder is not what the title gives; home always is', () => {
    assert.equal(slugIsHandEdited(page('node-tutorial/old')), false);
    assert.equal(slugIsHandEdited(page('node-tutorial/mine')), true);
    assert.equal(slugIsHandEdited(page('index', { title: 'Index' })), true);
    // posts: the whole slug, as before
    assert.equal(slugIsHandEdited({ collection: 'posts', title: 'Old', slug: 'x/old' }), true);
  });

  it('a new page\'s placeholder under a folder still follows its first title', () => {
    assert.equal(isPlaceholderSlug('node-tutorial/untitled-m3x9k2'), true);
    assert.equal(isPlaceholderSlug('node-tutorial/hello'), false);
  });
});
