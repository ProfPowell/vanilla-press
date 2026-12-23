import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

// The short-post composer in a real DOM (linkedom), with a stand-in API: nothing touches the network.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'Node'];
const saved = {};
let mod;

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  mod = await import('../../editor/assets/js/short-post.js');
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const para = (value) => ({ type: 'paragraph', children: [{ type: 'text', value }] });
const fig = (n) => ({ type: 'figure', attrs: { src: `/media/p${n}.jpg`, alt: '' } });

function setup(answer, { delayMs = 5 } = {}) {
  const calls = [];
  let blocks = [para('Hello')];
  const api = {
    previewShares: async (id, body) => { calls.push({ id, body }); return typeof answer === 'function' ? answer(body) : answer; },
  };
  const composer = mod.createComposer({ api, getDoc: () => ({ id: 'd1', blocks }), delayMs });
  document.body.replaceChildren(composer.el);
  return { composer, calls, setBlocks: (b) => { blocks = b; } };
}

describe('short post: no title field', () => {
  it('hides the title for a note and only a note', () => {
    assert.ok(mod.titleAttrs({ collection: 'notes' }).hidden !== undefined);
    assert.equal(mod.titleAttrs({ collection: 'posts' }), null);
    assert.equal(mod.isShortPost({ collection: 'notes' }), true);
    assert.equal(mod.isShortPost({ collection: 'posts' }), false);
  });

  it('offers only the image, emoji and symbol in the insert menu', () => {
    assert.equal(mod.insertAllowed({ collection: 'notes' }, { id: 'figure' }), true);
    assert.equal(mod.insertAllowed({ collection: 'notes' }, { id: 'emoji' }), true);
    assert.equal(mod.insertAllowed({ collection: 'notes' }, { id: 'symbol' }), true);
    assert.equal(mod.insertAllowed({ collection: 'notes' }, { id: 'heading2' }), false);
    assert.equal(mod.insertAllowed({ collection: 'notes' }, { id: 'callout_note' }), false);
    assert.equal(mod.insertAllowed({ collection: 'posts' }, { id: 'heading2' }), true);
  });
});

describe('short post: the preview', () => {
  it('shows one card per post with its count, and the images on post 1', async () => {
    const { composer, calls } = setup({
      posts: [
        { text: 'First part 1/2', count: 287, images: [{ src: '/media/a.jpg', alt: 'A' }], card: null },
        { text: 'Second part 2/2', count: 14, images: [], card: null },
      ],
      warnings: [], omitted: { code: 0, table: 0, embed: 0 },
    });
    composer.schedule();
    await wait(30);
    const cards = [...composer.el.querySelectorAll('[data-post]')];
    assert.equal(cards.length, 2);
    assert.match(cards[0].textContent, /First part 1\/2/);
    assert.match(cards[0].querySelector('[data-count]').textContent, /^287 \/ 300$/);
    assert.match(cards[1].querySelector('[data-count]').textContent, /^14 \/ 300$/);
    assert.equal(cards[0].querySelectorAll('img').length, 1);
    assert.equal(cards[1].querySelectorAll('img').length, 0);
    // the live blocks go with the request, not the saved copy
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, 'd1');
    assert.deepEqual(calls[0].body, { kind: 'short', blocks: [para('Hello')] });
  });

  it('waits 300 ms after the last change by default, and asks once', async () => {
    const calls = [];
    const composer = mod.createComposer({
      api: { previewShares: async (id, body) => { calls.push(body); return { posts: [], warnings: [] }; } },
      getDoc: () => ({ id: 'd1', blocks: [] }),
    });
    composer.schedule(); composer.schedule();
    await wait(150);
    composer.schedule();
    await wait(200);
    assert.equal(calls.length, 0);
    await wait(150);
    assert.equal(calls.length, 1);
  });

  it('keeps only the newest answer', async () => {
    let n = 0;
    const { composer, setBlocks } = setup(async () => {
      n += 1;
      const mine = n;
      await wait(mine === 1 ? 40 : 1);
      return { posts: [{ text: `answer ${mine}`, count: 1, images: [], card: null }], warnings: [] };
    });
    composer.schedule();
    await wait(15);
    setBlocks([para('x')]);
    composer.schedule();
    await wait(80);
    assert.match(composer.el.textContent, /answer 2/);
    assert.doesNotMatch(composer.el.textContent, /answer 1/);
  });

  it('says so when the preview cannot be made', async () => {
    const { composer } = setup(() => { throw new Error('offline'); });
    composer.schedule();
    await wait(30);
    assert.match(composer.el.textContent, /Can't show the preview/);
  });

  it('a fifth image shows the 4-image warning', async () => {
    const { composer } = setup({
      posts: [{ text: 'Look', count: 4, images: [1, 2, 3, 4].map((n) => ({ src: `/media/p${n}.jpg`, alt: '' })), card: null }],
      warnings: ['A post can carry 4 images; the rest are left out.'],
    });
    composer.schedule();
    await wait(30);
    const warnings = [...composer.el.querySelectorAll('[data-warning]')];
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].textContent, 'A post can carry 4 images; the rest are left out.');
    assert.equal(composer.el.querySelectorAll('[data-post] img').length, 4);
  });
});

describe('short post: a long note and a document switch', () => {
  it('says how many posts it goes out as', async () => {
    const { composer } = setup({
      posts: [{ text: 'a 1/2', count: 5, images: [], card: null }, { text: 'b 2/2', count: 5, images: [], card: null }],
      warnings: [],
    });
    composer.schedule();
    await wait(30);
    assert.match(composer.el.textContent, /This goes out as 2 posts\./);
  });

  it('sends the access on screen with the blocks', async () => {
    const calls = [];
    const composer = mod.createComposer({
      api: { previewShares: async (id, body) => { calls.push(body); return { posts: [], warnings: [] }; } },
      getDoc: () => ({ id: 'd1', blocks: [], access: 'friends' }),
      delayMs: 5,
    });
    composer.schedule();
    await wait(30);
    assert.equal(calls[0].access, 'friends');
  });

  it('clear() drops a slow answer from the note that was open before', async () => {
    const { composer } = setup(async () => { await wait(40); return { posts: [{ text: 'old note', count: 8, images: [], card: null }], warnings: [] }; });
    composer.schedule();
    await wait(15);
    composer.clear();
    await wait(60);
    assert.doesNotMatch(composer.el.textContent, /old note/);
  });
});

describe('short post: the button', () => {
  const ready = { groups: [{ id: 'social', services: [{ id: 'bluesky', ready: true }] }] };
  const notReady = { groups: [{ id: 'social', services: [{ id: 'bluesky', ready: false }] }] };

  it('names Bluesky only when Bluesky is ready and the post is public', () => {
    const note = { collection: 'notes', status: 'draft', access: 'public' };
    assert.equal(mod.blueskyReady(ready), true);
    assert.equal(mod.blueskyReady(notReady), false);
    assert.equal(mod.blueskyReady(null), false);
    assert.equal(mod.publishLabel(note, true), 'Publish and post to Bluesky');
    assert.equal(mod.publishLabel(note, false), 'Publish');
    assert.equal(mod.publishLabel({ ...note, access: 'friends' }, true), 'Publish');
    assert.equal(mod.publishLabel({ ...note, access: 'private' }, true), 'Publish');
    assert.equal(mod.publishLabel({ ...note, access: undefined }, true), 'Publish and post to Bluesky');
    assert.equal(mod.publishLabel({ ...note, collection: 'posts' }, true), 'Publish');
  });

  it('follows the server about who can see the post (a section can raise it)', () => {
    const note = { collection: 'notes', status: 'draft', access: 'public' };
    assert.equal(mod.publishLabel(note, true, false), 'Publish');
    assert.equal(mod.publishLabel({ ...note, access: 'friends' }, true, true), 'Publish and post to Bluesky');
  });

  it('the preview answer says whether the post is shareable; warnings and posts (with counts) are handed on', async () => {
    const seen = [];
    const composer = mod.createComposer({
      api: { previewShares: async () => ({ posts: [{ text: 'a', count: 1, images: [], card: null }], warnings: ['Careful'], shareable: false }) },
      getDoc: () => ({ id: 'd1', blocks: [], access: 'friends' }),
      onAnswer: (a) => seen.push(a),
      delayMs: 5,
    });
    composer.schedule();
    await wait(30);
    assert.deepEqual(seen, [{ shareable: false, warnings: ['Careful'], posts: [{ text: 'a', count: 1, images: [], card: null }] }]);
  });
});

describe('short post: the preview\'s pictures', () => {
  it('shows a library picture at the URL the app serves it from', async () => {
    const api = { previewShares: async () => ({ posts: [{ text: 'Hi', count: 2, images: [{ src: '/media/a.jpg', alt: 'A' }, { src: 'https://x.test/b.jpg', alt: '' }], card: null }], warnings: [] }) };
    const composer = mod.createComposer({ api, getDoc: () => ({ id: 'd1', blocks: [] }), delayMs: 1, site: 'my site' });
    await composer.refresh();
    const srcs = [...composer.el.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    assert.deepEqual(srcs, ['/sites/my%20site/media/a.jpg', 'https://x.test/b.jpg']);
  });
});

describe('shouldPreviewShort', () => {
  it('is true for notes only', async () => {
    const { shouldPreviewShort } = await import('../../editor/assets/js/doc-stats.js');
    assert.equal(shouldPreviewShort({ collection: 'notes' }), true);
    assert.equal(shouldPreviewShort({ collection: 'posts' }), false);
    assert.equal(shouldPreviewShort({ collection: 'pages' }), false);
    assert.equal(shouldPreviewShort(undefined), false);
  });
  it('a page edit never asks for a preview (gated like editor.js does)', async () => {
    const { shouldPreviewShort } = await import('../../editor/assets/js/doc-stats.js');
    const { composer, calls } = setup({ posts: [] });
    for (const meta of [{ collection: 'pages' }, { collection: 'posts' }]) if (shouldPreviewShort(meta)) composer.schedule();
    await wait(30);
    assert.equal(calls.length, 0);
    if (shouldPreviewShort({ collection: 'notes' })) composer.schedule();
    await wait(30);
    assert.equal(calls.length, 1);
  });
});
