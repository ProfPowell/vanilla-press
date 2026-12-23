import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { describeComponents, componentIndex } from '../../src/components/describe.js';

// "Choose example…" in the settings panel, in a real DOM, with the examples API stubbed.
const vpRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const index = componentIndex(describeComponents({ siteDir: null, vpRoot }), { enabledOnly: false });
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node', 'CSS', 'location'];
const saved = {};
const urls = [];
const FILES = ['/examples/a/index.html', '/examples/a/style.css', '/examples/a/app.js', '/examples/s/demo.session', '/examples/b/page.php'];

before(async () => {
  for (const k of GLOBALS) saved[k] = globalThis[k];
  for (const k of GLOBALS.filter((g) => g !== 'location')) globalThis[k] = win[k];
  globalThis.location = { search: '?site=s1' };
  globalThis.CSS ??= { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    if (/\/examples$/.test(String(url))) return Response.json({ roots: [], files: FILES.map((address) => ({ address, size: 1, mtime: 0 })), truncated: false });
    return Response.json({});
  };
  const proto = win.document.createElement('dialog').constructor.prototype;
  proto.showModal ??= function showModal() { this.setAttribute('open', ''); };
  proto.close ??= function close() { this.removeAttribute('open'); };
  // linkedom's <select> has a value getter only; the panel sets it
  const sel = win.document.createElement('select').constructor.prototype;
  Object.defineProperty(sel, 'value', {
    configurable: true,
    get() { return [...this.querySelectorAll('option')].find((o) => o.selected)?.value ?? ''; },
    set(v) { for (const o of this.querySelectorAll('option')) o.selected = o.value === v; },
  });
  await import('../../editor/assets/js/components/component-settings.js');
});
after(() => {
  for (const k of GLOBALS) { if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k]; }
  globalThis.fetch = saved.fetch;
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const nodeWith = (tag, attrs) => ({ type: { name: 'component_leaf' }, attrs: { tag, attrs, value: null, wrap: null } });

async function open(tag, attrs = {}) {
  const panel = win.document.createElement('component-settings');
  win.document.body.replaceChildren(panel);
  const patches = [];
  const apply = (patch) => {
    patches.push(patch);
    panel.show({ key: 'k', node: nodeWith(tag, patch.attrs), descriptor: index.get(tag), availability: 'on', label: tag }, apply);
  };
  panel.show({ key: 'k', node: nodeWith(tag, attrs), descriptor: index.get(tag), availability: 'on', label: tag }, apply);
  await tick();
  return { panel, patches };
}
const buttons = (panel) => [...panel.querySelectorAll('button.choose-example')];

describe('Choose example… in block settings', () => {
  it('shows beside each file attribute only', async () => {
    const lis = await open('code-block');
    assert.equal(buttons(lis.panel).length, 1);
    assert.ok(lis.panel.querySelector('[data-attr="src"]').parentNode.querySelector('button.choose-example'));
    for (const name of ['lines', 'highlight-lines', 'filename', 'language']) {
      assert.ok(!lis.panel.querySelector(`[data-attr="${name}"]`)?.parentNode.querySelector('button.choose-example'), name);
    }
    assert.equal(buttons((await open('code-playground')).panel).length, 3);
    assert.equal(buttons((await open('terminal-window')).panel).length, 1);
    assert.equal(buttons((await open('browser-window')).panel).length, 1);
    assert.equal(buttons((await open('qr-code')).panel).length, 0);
  });
  it('the button reads "Choose example…"', async () => {
    const { panel } = await open('terminal-window');
    assert.equal(buttons(panel)[0].textContent, 'Choose example…');
  });
  it('opens a picker filtered by the block and attribute; picking sets the attribute', async () => {
    const { panel, patches } = await open('code-playground');
    buttons(panel)[1].click(); // css-src
    for (let i = 0; i < 4; i++) await tick();
    const items = [...win.document.querySelectorAll('.example-picker-item')];
    assert.deepEqual(items.map((b) => b.textContent), ['/examples/a/style.css']);
    items[0].click();
    await tick();
    assert.equal(patches.at(-1).attrs['css-src'], '/examples/a/style.css');
    assert.equal(win.document.querySelector('dialog.example-picker'), null);
  });
  it('the picker filter box narrows the list', async () => {
    const { panel } = await open('code-block');
    buttons(panel)[0].click();
    for (let i = 0; i < 4; i++) await tick();
    assert.equal(win.document.querySelectorAll('.example-picker-item').length, FILES.length);
    const input = win.document.querySelector('.example-picker-filter');
    input.value = 'php';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    assert.deepEqual([...win.document.querySelectorAll('.example-picker-item')].map((b) => b.textContent), ['/examples/b/page.php']);
    win.document.querySelector('.example-picker-close').click();
  });
});
