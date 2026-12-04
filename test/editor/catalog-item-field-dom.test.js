import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { CATALOG } from '../../src/components/catalog.js';

// The `catalog-item` settings control (<item-card>) in a real DOM, with the catalog API stubbed.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node', 'CSS'];
const saved = {};
const urls = [];

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  globalThis.CSS ??= { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (/\/catalogs\/cat_art\/items$/.test(u)) return Response.json({ items: [{ slug: 'pedernal', title: 'Pedernal' }, { slug: 'dark-iris', title: 'Dark Iris' }] });
    if (/\/catalogs\/cat_games\/items$/.test(u)) return Response.json({ items: [{ slug: 'mario', title: 'Mario' }] });
    if (/\/catalogs$/.test(u)) return Response.json({ catalogs: [{ id: 'cat_art', slug: 'art', title: 'Art' }, { id: 'cat_games', slug: 'games', title: 'Games' }] });
    return Response.json({});
  };
  await import('../../editor/assets/js/components/component-settings.js');
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const descriptor = CATALOG.find((e) => e.package === 'vanilla-breeze').elements.find((e) => e.tag === 'item-card');
const nodeWith = (attrs) => ({ type: { name: 'component_leaf' }, attrs: { tag: 'item-card', attrs, value: null, wrap: null } });

async function open(attrs) {
  const panel = win.document.createElement('component-settings');
  win.document.body.replaceChildren(panel);
  const patches = [];
  const apply = (patch) => {
    patches.push(patch);
    panel.show({ key: 'k', node: nodeWith(patch.attrs), descriptor, availability: 'on', label: 'Item card' }, apply);
  };
  panel.show({ key: 'k', node: nodeWith(attrs), descriptor, availability: 'on', label: 'Item card' }, apply);
  for (let i = 0; i < 6; i++) await tick();
  return { panel, patches };
}
const change = (el, value) => { for (const o of el.querySelectorAll('option')) o.selected = false;
  for (const o of el.querySelectorAll('option')) if (o.value === value) o.selected = true; el.dispatchEvent(new win.Event('change', { bubbles: true })); };

describe('catalog-item control', () => {
  it('renders one control; lists catalogs, then the picked catalog\'s items; sets both attrs', async () => {
    const { panel, patches } = await open({});
    assert.equal(panel.querySelectorAll('[data-catalog-item]').length, 1);
    const cat = panel.querySelector('select[data-catalog]');
    assert.deepEqual([...cat.querySelectorAll('option')].map((o) => o.value), ['', 'art', 'games']);
    change(cat, 'art');
    for (let i = 0; i < 6; i++) await tick();
    assert.ok(urls.some((u) => /\/catalogs\/cat_art\/items$/.test(u)));
    const item = panel.querySelector('select[data-item]');
    assert.deepEqual([...item.querySelectorAll('option')].map((o) => o.value), ['', 'pedernal', 'dark-iris']);
    change(item, 'pedernal');
    assert.deepEqual(patches.at(-1).attrs, { catalog: 'art', item: 'pedernal' });
  });

  it('changing the catalog clears the item', async () => {
    const { panel, patches } = await open({ catalog: 'art', item: 'pedernal' });
    change(panel.querySelector('select[data-catalog]'), 'games');
    assert.deepEqual(patches.at(-1).attrs, { catalog: 'games' });
  });
});
