import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

// The ⋯ menu in a real DOM (linkedom).
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node'];
const saved = {};

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  globalThis.window = win;
  await import('../../editor/assets/js/components/more-menu.js');
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; delete globalThis.window; });

describe('more-menu', () => {
  it('separators and headings are not focusable and arrow keys skip them', () => {
    win.document.body.innerHTML = '<more-menu></more-menu>';
    const m = win.document.querySelector('more-menu');
    m.setItems([
      { id: 'a', text: 'A' }, { separator: true }, { id: 'b', text: 'B' },
      { separator: true }, { heading: 'Developer' }, { id: 'c', text: 'C' },
    ]);
    assert.deepEqual(m.items.map((i) => i.dataset.id), ['a', 'b', 'c']);
    assert.equal(m.menu.querySelector('[role=separator]') !== null, true);
    assert.equal(m.menu.textContent.includes('Developer'), true);
    m.menu.hidden = false;
    const key = (k) => m.menu.dispatchEvent(Object.assign(new win.Event('keydown'), { key: k, preventDefault() {} }));
    // linkedom keeps no focus state: track it through focus() and document.activeElement
    let active = m.items[0];
    for (const i of m.items) i.focus = () => { active = i; };
    Object.defineProperty(win.document, 'activeElement', { get: () => active, configurable: true });
    key('ArrowDown');
    assert.equal(win.document.activeElement.dataset.id, 'b');
    key('ArrowDown');
    assert.equal(win.document.activeElement.dataset.id, 'c');
    key('ArrowDown');
    assert.equal(win.document.activeElement.dataset.id, 'a');
    key('ArrowUp');
    assert.equal(win.document.activeElement.dataset.id, 'c');
  });
});
