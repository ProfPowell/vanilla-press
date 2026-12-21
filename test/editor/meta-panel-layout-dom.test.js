import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { registerHooks } from 'node:module';

// editor.js pulls in ProseMirror through the browser's import map; the panel only
// needs its save hooks, so they are stubbed (resolve hook, panel-only).
const EDITOR_STUB = 'data:text/javascript,' + encodeURIComponent(
  'const n = () => {}; export const saveDocument = n, loadDocument = n, handleSaveError = n, loadVersionOnDisk = n,'
  + ' setSlugHandEdited = n, refreshMetaLine = n, metaEdited = n, deleteDoc = n, exportDocument = n, getEditorDoc = n,'
  + ' getPostVersions = async () => [], versionDifferences = () => [], canRestoreVersion = () => true, restoreVersion = n;');
registerHooks({
  resolve(specifier, context, next) {
    if (/\/editor\.js$/.test(specifier)) {
      return { url: EDITOR_STUB, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

// The Layout select in <meta-panel>, in a real DOM (linkedom), with fetch stubbed.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'window', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node'];
const saved = {};
let getCurrentMeta, resetCurrentMeta;
let layouts;
let sections = [];
// linkedom's select.value is read-only; give it the browser's setter (select the matching option)
{
  const proto = Object.getPrototypeOf(win.document.createElement('select'));
  Object.defineProperty(proto, 'value', {
    configurable: true,
    get() { return (this.querySelector('option[selected]') ?? this.options[0])?.value; },
    set(v) { for (const o of this.options) { if (o.value === v) o.setAttribute('selected', ''); else o.removeAttribute('selected'); } },
  });
}
const OLD = "This site's Cook is too old for layouts built on other layouts; update cook-ssg";

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/layouts')) {
      if (layouts instanceof Error) throw layouts;
      return Response.json(layouts);
    }
    if (String(url).includes('/sections')) return Response.json({ sections });
    return Response.json({ value: '{}' });
  };
  ({ getCurrentMeta, resetCurrentMeta } = await import('../../editor/assets/js/meta-state.js'));
  await import('../../editor/assets/js/components/meta-panel.js');
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const LIST = {
  supported: true, message: '',
  layouts: [
    { name: 'wide', label: 'Wide', abstract: false, usable: true, editable: true, missing: false, slots: [] },
    { name: 'article', label: 'Article', abstract: false, usable: true, editable: true, missing: false, slots: [] },
    { name: 'kid', label: 'Kid', abstract: false, usable: false, editable: true, missing: false, slots: [] },
    { name: 'base', label: 'Base', abstract: true, usable: true, editable: true, missing: false, slots: [] },
  ],
};

async function mount(meta, listing) {
  layouts = listing;
  resetCurrentMeta({ collection: 'posts', ...meta });
  const panel = document.createElement('meta-panel');
  document.body.replaceChildren(panel);
  await tick();
  return panel;
}
const opts = (panel) => [...panel.querySelectorAll('#meta-layout option')];

describe('meta-panel Layout select', () => {
  it('follows Collection: default first, then layouts by label, unusable disabled', async () => {
    const panel = await mount({}, LIST);
    assert.equal(panel.querySelector('label[for="meta-layout"]').textContent, 'Layout');
    assert.deepEqual(opts(panel).map((o) => o.textContent), ['Collection default (post)', 'Article', 'Kid', 'Wide']);
    assert.equal(opts(panel)[2].disabled, true);
    assert.equal(panel.querySelector('#meta-layout').value, '');
    assert.equal(panel.querySelector('[data-layout-note]').hidden, true);
  });

  it('selects the document\'s layout; a deleted one shows as (missing) and is kept', async () => {
    const panel = await mount({ layout: 'gone' }, LIST);
    const select = panel.querySelector('#meta-layout');
    assert.equal(select.value, 'gone');
    assert.equal(opts(panel).at(-1).textContent, 'gone (missing)');
    assert.equal(getCurrentMeta().layout, 'gone');
  });

  it('shows the listing\'s message in a meta-note', async () => {
    const panel = await mount({}, { ...LIST, message: OLD });
    const note = panel.querySelector('p.meta-note');
    assert.equal(note.textContent, OLD);
    assert.equal(note.hidden, false);
  });

  it('a failed fetch leaves the default and the current value; the panel still works', async () => {
    const panel = await mount({ layout: 'wide' }, new Error('down'));
    assert.deepEqual(opts(panel).map((o) => o.textContent), ['Collection default (post)', 'wide (missing)']);
    assert.equal(panel.querySelector('#meta-layout').value, 'wide');
  });

  it('choosing a layout sets meta.layout and fires vp-layout-change with the listing', async () => {
    const panel = await mount({}, LIST);
    let detail = null;
    document.body.addEventListener('vp-layout-change', (e) => { detail = e.detail; });
    const select = panel.querySelector('#meta-layout');
    select.value = 'wide';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    assert.equal(getCurrentMeta().layout, 'wide');
    assert.equal(detail.layout, 'wide');
    assert.equal(detail.listing.layouts.length, 4);
  });

  it('choosing the default clears it', async () => {
    const panel = await mount({ layout: 'wide' }, LIST);
    let detail = null;
    document.body.addEventListener('vp-layout-change', (e) => { detail = e.detail; });
    const select = panel.querySelector('#meta-layout');
    select.value = '';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    assert.equal(getCurrentMeta().layout, '');
    assert.equal(detail.layout, '');
  });
});

describe('meta-panel setEditable', () => {
  it('off: every field is inert, Versions stays readable; on: all back', async () => {
    const panel = await mount({}, LIST);
    panel.setEditable(false);
    const parts = [...panel.children];
    const versions = panel.querySelector('[data-versions]');
    assert.ok(parts.length > 3);
    for (const el of parts) assert.equal(el.hasAttribute('inert'), el !== versions, el.className || el.tagName);
    panel.setEditable(true);
    for (const el of parts) assert.equal(el.hasAttribute('inert'), false);
  });

  it('stays off when the panel renders again', async () => {
    const panel = await mount({}, LIST);
    panel.setEditable(false);
    panel.render();
    assert.equal(panel.querySelector('#meta-slug').closest('[inert]') != null, true);
    panel.setEditable(true);
  });
});

describe('meta-panel for a page: Address, Section and the layout note', () => {
  const PAGES = {
    supported: true, message: '',
    layouts: [
      { name: 'page', label: 'Page', abstract: false, usable: true, slots: [], showsContent: true },
      { name: 'cards', label: 'Cards', abstract: false, usable: true, slots: [], showsContent: false },
    ],
  };
  const NOTE = "This layout doesn't show the page's text.";
  const label = (panel) => panel.querySelector('label[for="meta-slug"]').textContent;
  const prefix = (panel) => panel.querySelector('[data-url-prefix]').textContent;
  const sectionField = (panel) => panel.querySelector('#meta-section').closest('.field');
  const contentNote = (panel) => panel.querySelector('[data-layout-content-note]');
  const input = (el, value) => { el.value = value; el.dispatchEvent(new win.Event('input', { bubbles: true })); };

  it('a page shows Address with a / prefix (no /pages/), and the Section select', async () => {
    sections = [{ id: 'art', label: 'Art', access: 'friends' }];
    const panel = await mount({ collection: 'pages', slug: 'art/sketches' }, PAGES);
    sections = [];
    assert.equal(label(panel), 'Address');
    assert.equal(prefix(panel), '/');
    assert.equal(panel.querySelector('#meta-slug').value, 'art/sketches');
    assert.equal(sectionField(panel).hidden, false);
    assert.deepEqual([...panel.querySelectorAll('#meta-section option')].map((o) => o.textContent), ['From the address (Art)', 'Art']);
    // Art is friends-only: the page is too, without a section field
    assert.equal(panel.querySelector('#meta-access').value, 'friends');
  });

  it('a post keeps URL, its collection prefix and no Section select', async () => {
    const panel = await mount({ collection: 'posts', slug: 'hello' }, PAGES);
    assert.equal(label(panel), 'URL');
    assert.equal(prefix(panel), '/posts/');
    assert.equal(sectionField(panel).hidden, true);
    assert.equal(panel.querySelector('#meta-slug').readOnly, false);
    assert.equal(contentNote(panel).hidden, true);
  });

  it('the home page shows / read-only', async () => {
    const panel = await mount({ collection: 'pages', slug: 'index' }, PAGES);
    const slug = panel.querySelector('#meta-slug');
    assert.equal(slug.value, '');
    assert.equal(slug.readOnly, true);
    assert.equal(prefix(panel), '/');
  });

  it('an address with folders is saved; one the rules refuse is not, and the hint says why', async () => {
    const panel = await mount({ collection: 'pages', slug: 'about' }, PAGES);
    const slug = panel.querySelector('#meta-slug');
    input(slug, '/about/me/');
    assert.equal(getCurrentMeta().slug, 'about/me');
    input(slug, 'About Me');
    assert.equal(getCurrentMeta().slug, 'about/me');
    const hint = panel.querySelector('[data-address-hint]');
    assert.equal(hint.textContent, 'Use lowercase letters, digits, - . _ and / between folders.');
    assert.equal(hint.hidden, false);
  });

  it('picking a section sets meta.section', async () => {
    sections = [{ id: 'art', label: 'Art', access: 'friends' }];
    const panel = await mount({ collection: 'pages', slug: 'about' }, PAGES);
    sections = [];
    const select = panel.querySelector('#meta-section');
    select.value = 'art';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    assert.equal(getCurrentMeta().section, 'art');
    assert.equal(panel.querySelector('#meta-access').value, 'friends');
  });

  it("picking a layout without ${content} shows the note; picking one with it hides it", async () => {
    const panel = await mount({ collection: 'pages', slug: 'about', layout: 'page' }, PAGES);
    assert.equal(contentNote(panel).hidden, true);
    const select = panel.querySelector('#meta-layout');
    select.value = 'cards';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    assert.equal(contentNote(panel).textContent, NOTE);
    assert.equal(contentNote(panel).hidden, false);
    select.value = 'page';
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
    assert.equal(contentNote(panel).hidden, true);
  });
});

describe('a save refused because a page Vanilla Press did not make is at the address', () => {
  const TEXT = "There's already a page at /about/me/ that Vanilla Press didn't make. Replace it with this one?";
  const refusal = (url = '/about/me/') => Object.assign(new Error(TEXT), { status: 409, data: { code: 'take-over', url, error: TEXT } });
  let createTakeOverSave, setCurrentMeta;
  before(async () => {
    ({ createTakeOverSave } = await import('../../editor/assets/js/take-over-save.js'));
    ({ setCurrentMeta } = await import('../../editor/assets/js/meta-state.js'));
  });

  /** The take-over save with fakes; `stored` is the page as the server has it. */
  function setup(panel, stored, { answer = false } = {}) {
    const calls = { asked: 0, errors: [], notes: [], saveAgain: 0 };
    const takeOver = createTakeOverSave({
      ask: async () => { calls.asked++; return answer; },
      getDocument: async () => stored,
      currentDocId: () => 'doc_p',
      keepSlug: (slug) => { setCurrentMeta({ slug }); panel.showAddress(getCurrentMeta()); },
      addNote: (text) => calls.notes.push(text),
      showError: (text) => calls.errors.push(text),
      saveAgain: async () => { calls.saveAgain++; return true; },
    });
    return { takeOver, calls };
  }

  it('Cancel with the Address field focused: the field shows the stored address again', async () => {
    const panel = await mount({ collection: 'pages', slug: 'about', status: 'published' }, LIST);
    const slug = panel.querySelector('#meta-slug');
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => slug });
    try {
      slug.value = 'about/me';
      slug.dispatchEvent(new win.Event('input', { bubbles: true }));
      assert.equal(getCurrentMeta().slug, 'about/me');
      const { takeOver, calls } = setup(panel, { meta: { slug: 'about' } });
      const out = await takeOver.save('doc_p', 'about/me', async () => { throw refusal(); });
      assert.deepEqual(out, { done: true });
      assert.equal(calls.asked, 1);
      assert.equal(getCurrentMeta().slug, 'about');
      assert.equal(slug.value, 'about');
      assert.deepEqual(calls.notes, ['Not moved: the page at /about/me/ stays as it is.']);
      assert.equal(calls.saveAgain, 1);
    } finally {
      delete document.activeElement;
    }
  });

  it('Replace: sent again with takeOver: true', async () => {
    const panel = await mount({ collection: 'pages', slug: 'about/me' }, LIST);
    const { takeOver } = setup(panel, { meta: { slug: 'about' } }, { answer: true });
    const sent = [];
    const out = await takeOver.save('doc_p', 'about/me', async (extra) => {
      sent.push(extra);
      if (!extra.takeOver) throw refusal();
      return { id: 'doc_p' };
    });
    assert.deepEqual(out, { saved: { id: 'doc_p' } });
    assert.deepEqual(sent, [{}, { takeOver: true }]);
  });

  it("the page's own stored address is refused: Cancel saves nothing more and auto-save stops asking until it changes", async () => {
    const panel = await mount({ collection: 'pages', slug: 'about', status: 'published' }, LIST);
    const { takeOver, calls } = setup(panel, { meta: { slug: 'about' } });
    const out = await takeOver.save('doc_p', 'about', async () => { throw refusal('/about/'); });
    assert.deepEqual(out, { done: false });
    assert.equal(calls.saveAgain, 0);
    assert.deepEqual(calls.errors, ["Not saved: the page at /about/ wasn't made by Vanilla Press. Publish or Update to replace it, or change the address."]);
    // Auto-save: held, not asked again
    assert.equal(takeOver.blocked('doc_p', 'about'), calls.errors[0]);
    assert.equal(takeOver.blocked('doc_p', 'about/new'), null);
    assert.equal(takeOver.blocked('doc_other', 'about'), null);
    // Publish / Update: asked again
    takeOver.forget('doc_p');
    assert.equal(takeOver.blocked('doc_p', 'about'), null);
    assert.equal(calls.asked, 1);
  });

  it('while its question is open, other saves are held', async () => {
    const panel = await mount({ collection: 'pages', slug: 'about' }, LIST);
    let release;
    const takeOver = createTakeOverSave({
      ask: () => new Promise((r) => { release = r; }),
      getDocument: async () => ({ meta: { slug: 'about' } }), currentDocId: () => 'doc_p',
      keepSlug: () => {}, addNote: () => {}, showError: () => {}, saveAgain: async () => true,
    });
    const pending = takeOver.save('doc_p', 'about/me', async () => { throw refusal(); });
    await tick();
    assert.equal(takeOver.waiting('doc_p'), true);
    assert.equal(takeOver.waiting('doc_other'), false);
    release(true);
    await pending.catch(() => {});
    assert.equal(takeOver.waiting('doc_p'), false);
    void panel;
  });

  it('any other error is thrown as it was', async () => {
    const panel = await mount({ collection: 'pages', slug: 'about' }, LIST);
    const { takeOver, calls } = setup(panel, { meta: { slug: 'about' } });
    const err = Object.assign(new Error('x'), { status: 422, data: {} });
    await assert.rejects(takeOver.save('doc_p', 'about', async () => { throw err; }), err);
    assert.equal(calls.asked, 0);
  });
});
