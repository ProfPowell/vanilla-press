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
