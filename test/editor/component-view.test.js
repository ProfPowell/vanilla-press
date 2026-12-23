import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { schema } from '../../editor/assets/js/schema.js';

const { document } = parseHTML('<!doctype html><html><body></body></html>');
let saved;
before(() => { saved = globalThis.document; globalThis.document = document; });
after(() => { globalThis.document = saved; });

const leaf = (tag, attrs = {}) => schema.node('component_leaf', { tag, attrs, value: '', wrap: null });

async function render(tag, attrs) {
  const { ComponentView } = await import('../../editor/assets/js/blocks/component-view.js');
  const view = new ComponentView(leaf(tag, attrs), {}, () => 0);
  return view;
}

describe('ComponentView: theme-picker preview', () => {
  it('renders the theme-picker inert so a click cannot re-theme the editor', async () => {
    const view = await render('theme-picker', { scope: 'page' });
    assert.equal(view.el.localName, 'theme-picker');
    assert.ok(view.el.hasAttribute('inert'));
    view.destroy();
  });
  it('leaves other interactive leaves live', async () => {
    for (const tag of ['image-gallery', 'youtube-player']) {
      const view = await render(tag, {});
      assert.ok(!view.el.hasAttribute('inert'), tag);
      view.destroy();
    }
  });
});

describe('ComponentView: example-file attributes', () => {
  it('the live element never gets them, while the node keeps them', async () => {
    const cases = {
      'code-block': { src: '/e/a.js', language: 'js' },
      'browser-window': { src: '/e/a.html', url: 'https://x.test' },
      'code-playground': { 'html-src': '/a.html', 'css-src': '/a.css', 'js-src': '/a.js' },
      'terminal-window': { 'session-src': '/s.session', title: 'T' },
    };
    const { syncAttributes } = await import('../../editor/assets/js/component-loader.js');
    for (const [tag, attrs] of Object.entries(cases)) {
      const view = await render(tag, attrs);
      for (const name of Object.keys(attrs).filter((n) => /src$/.test(n))) {
        assert.equal(view.el.hasAttribute(name), false, `${tag} ${name}`);
      }
      assert.equal(view.node.attrs.attrs[Object.keys(attrs)[0]], Object.values(attrs)[0]);
      // an update keeps them off too
      const next = leaf(tag, { ...attrs, extra: 'x' });
      view.update(next);
      for (const name of Object.keys(attrs).filter((n) => /src$/.test(n))) assert.equal(view.el.hasAttribute(name), false);
      assert.ok(view.el.hasAttribute('extra'));
      view.destroy();
    }
    const ext = await render('browser-window', { src: 'https://example.com/x', title: 'T' });
    assert.equal(ext.el.getAttribute('src'), 'https://example.com/x');
    ext.destroy();
    const pdf = await render('pdf-viewer', { src: '/media/a.pdf' });
    assert.equal(pdf.el.getAttribute('src'), '/media/a.pdf');
    pdf.destroy();
  });
});

describe('ComponentView: external browser-window src', () => {
  it('keeps an http(s) src on the live element, strips an example address', async () => {
    const { syncAttributes } = await import('../../editor/assets/js/component-loader.js');
    const el = document.createElement('browser-window');
    syncAttributes(el, {}, { src: 'http://example.com/' });
    assert.equal(el.getAttribute('src'), 'http://example.com/');
    syncAttributes(el, { src: 'http://example.com/' }, { src: 'https://example.com/' });
    assert.equal(el.getAttribute('src'), 'https://example.com/');
    const own = document.createElement('browser-window');
    syncAttributes(own, {}, { src: '/e/a.html' });
    assert.equal(own.hasAttribute('src'), false);
  });
});
