import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';

// The Pages section in a real DOM (linkedom), with fetch stubbed. Never hand a linkedom node to assert.
const page = readFileSync(new URL('../../app/site.html', import.meta.url), 'utf8');
const win = parseHTML(page.replace(/<script[^>]*><\/script>/g, ''));
const GLOBALS = ['window', 'document', 'HTMLElement', 'Event', 'CSS', 'location'];
const saved = {};
let initPagesSection, calls, responders, docs, section;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const $ = (id) => win.document.getElementById(id);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const click = (el) => el.dispatchEvent(new win.Event('click', { bubbles: true }));
const pageDoc = (slug, extra = {}) => ({ id: `d-${slug.replaceAll('/', '_')}`, meta: { title: slug, slug, collection: 'pages', status: 'draft', ...extra } });

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = k === 'window' ? win : win[k] ?? globalThis[k]; }
  globalThis.CSS ??= { escape: (s) => s };
  const proto = Object.getPrototypeOf(win.document.createElement('dialog'));
  proto.showModal = function showModal() { this.setAttribute('open', ''); };
  proto.close = function close() { this.removeAttribute('open'); this.dispatchEvent(new win.Event('close')); };
  Object.defineProperty(proto, 'open', { configurable: true, get() { return this.hasAttribute('open'); } });
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const path = String(url).replace(/^\/api\/sites\/my%20site/, '');
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null });
    const r = responders[`${method} ${path}`];
    if (r) return r(calls.at(-1).body);
    if (method === 'GET' && path === '/documents') return Response.json(docs);
    if (method === 'GET' && path === '/layout-files') {
      return Response.json({ supported: true, layouts: [{ kind: 'layout', name: 'page', label: 'Page' }, { kind: 'layout', name: 'wide', label: 'Wide' }], includes: [] });
    }
    return Response.json({});
  };
  ({ initPagesSection } = await import('../../app/assets/js/pages-page.js'));
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});

beforeEach(async () => {
  calls = [];
  responders = {};
  docs = [pageDoc('index', { title: 'Home' }), pageDoc('about', { title: 'About' }), pageDoc('node-tutorial/01-setup', { title: 'Setup' }),
    { id: 'p1', meta: { title: 'A post', slug: 'a-post', collection: 'posts', status: 'draft' } }];
  globalThis.location = { href: '' };
  const old = $('pages-section');
  old.replaceWith(old.cloneNode(true));
  section = await initPagesSection({ siteId: 'my site', root: $('pages-section') });
  await section.show();
  await settle();
});

describe('Pages section', () => {
  it('the rail lists Pages', () => {
    assert.ok([...win.document.querySelectorAll('#rail-sections a')].some((a) => text(a) === 'Pages'));
  });

  it('lists pages and a folder row, each page linking to the editor', () => {
    const items = [...$('pages-list').querySelectorAll('li')];
    assert.deepEqual(items.map((li) => li.getAttribute('data-address')), ['', 'about', 'node-tutorial', 'node-tutorial/01-setup']);
    assert.match(text(items[0]), /Home/);
    assert.match(text(items[0]), /^Home\//);
    assert.equal(items[1].querySelector('a').getAttribute('href'), '/editor/?site=my%20site#doc-d-about');
    assert.equal(items[2].querySelector('a'), null);
    assert.match(text(items[2]), /New page here/);
    assert.match(text(items[3]), /\/node-tutorial\/01-setup\//);
    assert.equal($('pages-empty').hidden, true);
  });

  it('New page offers Title, Address, and the site layouts with page chosen', async () => {
    click($('pages-new'));
    await settle();
    assert.equal($('pages-new-dialog').open, true);
    assert.deepEqual([...$('pages-new-layout').options].map((o) => o.value), ['page', 'wide']);
    assert.equal([...$('pages-new-layout').options].find((o) => o.selected).value, 'page');
    $('pages-new-title').value = 'Our Story';
    $('pages-new-title').oninput();
    assert.equal($('pages-new-address').value, 'our-story');
  });

  it('New page here prefills the folder, and an edited address stops following the title', async () => {
    click($('pages-list').querySelector('[data-new-here]'));
    await settle();
    assert.equal($('pages-new-address').value, 'node-tutorial/');
    $('pages-new-title').value = 'Express Basics';
    $('pages-new-title').oninput();
    assert.equal($('pages-new-address').value, 'node-tutorial/express-basics');
    $('pages-new-address').value = 'node-tutorial/express';
    $('pages-new-address').oninput();
    $('pages-new-title').value = 'Express Basics 2';
    $('pages-new-title').oninput();
    assert.equal($('pages-new-address').value, 'node-tutorial/express');
  });

  it('Create posts the page and opens the editor', async () => {
    responders['POST /documents'] = () => Response.json({ id: 'd-new', meta: {} }, { status: 201 });
    click($('pages-new'));
    await settle();
    $('pages-new-title').value = 'Our Story';
    $('pages-new-title').oninput();
    $('pages-new-layout').options[1].setAttribute('selected', '');
    for (const o of $('pages-new-layout').options) o.toggleAttribute('selected', o.value === 'wide');
    $('pages-new-form').onsubmit(new win.Event('submit'));
    await settle();
    const post = calls.find((c) => c.method === 'POST');
    assert.deepEqual(post.body, {
      meta: { title: 'Our Story', slug: 'our-story', collection: 'pages', status: 'draft', layout: 'wide' },
      blocks: [{ type: 'paragraph', children: [] }],
    });
    assert.equal(globalThis.location.href, '/editor/?site=my%20site#doc-d-new');
  });

  it("shows the server's message when the address is refused", async () => {
    responders['POST /documents'] = () => Response.json({ error: 'That address is taken by Posts.' }, { status: 400 });
    click($('pages-new'));
    await settle();
    $('pages-new-title').value = 'Posts';
    $('pages-new-title').oninput();
    $('pages-new-form').onsubmit(new win.Event('submit'));
    await settle();
    assert.equal($('pages-new-dialog').open, true);
    assert.equal(text($('pages-new-error')), 'That address is taken by Posts.');
    assert.equal(globalThis.location.href, '');
  });

  it('refuses a bad address without asking the server', async () => {
    click($('pages-new'));
    await settle();
    $('pages-new-title').value = 'X';
    $('pages-new-address').value = 'Bad Address';
    $('pages-new-form').onsubmit(new win.Event('submit'));
    await settle();
    assert.match(text($('pages-new-error')), /lowercase letters/);
    assert.equal(calls.some((c) => c.method === 'POST'), false);
  });
});
