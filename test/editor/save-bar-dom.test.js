import { describe, it, before, after, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';

// The save bar in a real DOM (linkedom).
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node'];
const saved = {};
let bar;

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  await import('../../editor/assets/js/components/save-bar.js');
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

function fresh() {
  win.document.body.innerHTML = '<save-bar hidden></save-bar>';
  bar = win.document.querySelector('save-bar');
  return bar;
}
const buttons = () => [...bar.querySelectorAll('button')];
const labels = () => buttons().map((b) => b.textContent);
const click = (label) => buttons().find((b) => b.textContent === label).dispatchEvent(new win.Event('click'));
const AT = new Date(Date.now() - 2 * 60000).toISOString();

describe('save bar', () => {
  it('an error is role=alert and stays until clear()', () => {
    fresh().show({ tone: 'error', text: 'Save failed', actions: [{ label: 'Try again', run() {} }] });
    assert.equal(bar.hidden, false);
    assert.equal(bar.getAttribute('role'), 'alert');
    assert.ok(bar.textContent.includes('Save failed'));
    click('Try again');
    assert.equal(bar.hidden, false);
    bar.clear();
    assert.equal(bar.hidden, true);
    assert.equal(bar.textContent, '');
  });

  it('warn and info are role=status; the text is shown verbatim', () => {
    fresh().show({ tone: 'warn', text: "Unsaved work isn't protected in this browser", actions: [] });
    assert.equal(bar.getAttribute('role'), 'status');
    assert.ok(bar.textContent.includes("Unsaved work isn't protected in this browser"));
    bar.show({ tone: 'info', text: 'x', actions: [] });
    assert.equal(bar.getAttribute('role'), 'status');
  });

  it('text is never parsed as HTML', () => {
    fresh().show({ tone: 'error', text: '<b>hi</b>', actions: [] });
    assert.equal(bar.querySelector('b'), null);
  });

  it('a restore offer has three buttons; Restore runs once and hides the bar', () => {
    let n = 0;
    fresh().showRestore({ kind: 'restore', at: AT }, { differences: ['Title changed'], onRestore: () => n++, onRestoreAsNew() {}, onDiscard() {} });
    assert.deepEqual(labels(), ['Restore', 'Show differences', 'Discard']);
    assert.ok(bar.textContent.includes('Unsaved changes from 2 minutes ago'));
    click('Restore');
    assert.equal(n, 1);
    assert.equal(bar.hidden, true);
  });

  it('a stale offer has exactly Restore as a new draft and Discard', () => {
    let a = 0, d = 0;
    fresh().showRestore({ kind: 'stale', at: AT }, { differences: [], onRestore() {}, onRestoreAsNew: () => a++, onDiscard: () => d++ });
    assert.deepEqual(labels(), ['Restore as a new draft', 'Discard']);
    assert.ok(bar.textContent.includes('Unsaved changes from 2 minutes ago, made before this post was changed elsewhere'));
    click('Restore as a new draft');
    assert.equal(a, 1);
    assert.equal(bar.hidden, true);
    fresh().showRestore({ kind: 'stale', at: AT }, { differences: [], onRestore() {}, onRestoreAsNew() {}, onDiscard: () => d++ });
    click('Discard');
    assert.equal(d, 1);
    assert.equal(bar.hidden, true);
  });

  it('Show differences toggles a list of the lines', () => {
    fresh().showRestore({ kind: 'restore', at: AT }, { differences: ['Title changed', 'Body is longer'], onRestore() {}, onRestoreAsNew() {}, onDiscard() {} });
    const btn = buttons().find((b) => b.textContent === 'Show differences');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    assert.equal(bar.querySelector('ul').hidden, true);
    btn.dispatchEvent(new win.Event('click'));
    assert.equal(btn.getAttribute('aria-expanded'), 'true');
    const ul = bar.querySelector('ul');
    assert.equal(ul.hidden, false);
    assert.deepEqual([...ul.querySelectorAll('li')].map((l) => l.textContent), ['Title changed', 'Body is longer']);
    btn.dispatchEvent(new win.Event('click'));
    assert.equal(ul.hidden, true);
  });

  it('show() replaces a restore offer', () => {
    fresh().showRestore({ kind: 'restore', at: AT }, { differences: ['a'], onRestore() {}, onRestoreAsNew() {}, onDiscard() {} });
    bar.show({ tone: 'error', text: 'Save failed', actions: [] });
    assert.deepEqual(labels(), []);
    assert.equal(bar.querySelector('ul'), null);
  });
});

describe('save bar: result messages', () => {
  afterEach(() => mock.timers.reset());

  it('done clears after 6000 ms', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    fresh().notify({ tone: 'done', text: 'Published' });
    assert.equal(bar.hidden, false);
    assert.equal(bar.getAttribute('data-tone'), 'done');
    assert.equal(bar.getAttribute('role'), 'status');
    assert.ok(bar.textContent.includes('Published'));
    mock.timers.tick(5999);
    assert.equal(bar.hidden, false);
    mock.timers.tick(1);
    assert.equal(bar.hidden, true);
    assert.equal(bar.textContent, '');
  });

  it('error stays (role=alert) until dismissed', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    fresh().notify({ tone: 'error', text: 'Build failed' });
    mock.timers.tick(60000);
    assert.equal(bar.hidden, false);
    assert.equal(bar.getAttribute('role'), 'alert');
    click('Dismiss');
    assert.equal(bar.hidden, true);
  });

  it('warn and info stay', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    for (const tone of ['warn', 'info']) {
      fresh().notify({ tone, text: 'x' });
      mock.timers.tick(60000);
      assert.equal(bar.hidden, false);
    }
  });

  it('a new notify replaces the old, and the old done timer does not clear the new one', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    fresh().notify({ tone: 'done', text: 'Published' });
    mock.timers.tick(4000);
    bar.notify({ tone: 'error', text: 'Not updated' });
    assert.ok(!bar.textContent.includes('Published'));
    assert.ok(bar.textContent.includes('Not updated'));
    mock.timers.tick(10000);
    assert.equal(bar.hidden, false);
    assert.ok(bar.textContent.includes('Not updated'));
  });

  it('details render as a list, behind a Details button', () => {
    fresh().notify({ tone: 'error', text: 'Build failed', details: ['line one', 'line two'] });
    const ul = bar.querySelector('ul');
    assert.deepEqual([...ul.querySelectorAll('li')].map((l) => l.textContent), ['line one', 'line two']);
    assert.equal(ul.hidden, true);
    click('Details');
    assert.equal(ul.hidden, false);
  });

  it('a link follows the text', () => {
    fresh().notify({ tone: 'done', text: 'Live', link: 'https://x.test/a' });
    const a = bar.querySelector('a');
    assert.equal(a.getAttribute('href'), 'https://x.test/a');
    assert.equal(a.getAttribute('target'), '_blank');
  });

  it('restore offer still works alongside: it wins, the notify waits and shows after', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    let restored = 0;
    fresh().notify({ tone: 'done', text: 'Published' });
    bar.showRestore({ kind: 'restore', at: AT }, { differences: [], onRestore() { restored++; }, onDiscard() {} });
    assert.ok(bar.textContent.includes('Unsaved changes'));
    assert.ok(!bar.textContent.includes('Published'));
    bar.notify({ tone: 'warn', text: 'Saved (not connected to GitHub)' });
    assert.ok(!bar.textContent.includes('Saved (not connected'), 'a notify does not replace a problem');
    mock.timers.tick(20000); // the wait does not eat the 6 s
    click('Restore');
    assert.equal(restored, 1);
    assert.equal(bar.hidden, false);
    assert.ok(bar.textContent.includes('Saved (not connected to GitHub)'), 'the waiting notify shows');
  });

  it('a save problem replaces a shown notify; clear() brings it back with a fresh 6 s', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    fresh().notify({ tone: 'done', text: 'Published' });
    mock.timers.tick(3000);
    bar.show({ tone: 'error', text: 'Save failed', actions: [] });
    assert.equal(bar.getAttribute('role'), 'alert');
    mock.timers.tick(10000);
    assert.ok(bar.textContent.includes('Save failed'));
    bar.clear();
    assert.ok(bar.textContent.includes('Published'));
    mock.timers.tick(6000);
    assert.equal(bar.hidden, true);
  });

  it('clear() with no waiting notify hides, as before', () => {
    fresh().show({ tone: 'error', text: 'Save failed' });
    bar.clear();
    assert.equal(bar.hidden, true);
  });

  it('clearNotice(key) drops only a message with that key', () => {
    fresh().notify({ tone: 'error', text: 'Backup', key: 'backup' });
    bar.clearNotice('preview');
    assert.equal(bar.hidden, false);
    bar.clearNotice('backup');
    assert.equal(bar.hidden, true);
  });
});

describe('save bar: a save and the notices', () => {
  it('a real save clears only the live message (key), never an error or warn', () => {
    // site-mode.js calls clearNotice(LIVE_NOTICE_KEY) on a real save of a published post
    for (const tone of ['error', 'warn']) {
      fresh().notify({ tone, text: 'Build failed' });
      bar.clearNotice('live');
      assert.equal(bar.hidden, false, tone);
      assert.ok(bar.textContent.includes('Build failed'));
    }
    fresh().notify({ tone: 'done', text: 'Live', key: 'live' });
    bar.clearNotice('live');
    assert.equal(bar.hidden, true);
  });

  it('a log string renders in a <pre>, text kept as is', () => {
    fresh().notify({ tone: 'error', text: 'Build failed', details: 'a\n  indented\nb' });
    const pre = bar.querySelector('pre');
    assert.equal(pre.textContent, 'a\n  indented\nb');
    assert.equal(pre.hidden, true);
    assert.equal(bar.querySelector('li'), null);
    click('Details');
    assert.equal(pre.hidden, false);
  });
});

describe('editor header', () => {
  const html = readFileSync(new URL('../../editor/index.html', import.meta.url), 'utf8');
  it('has no action-state line or report block (results go to the strip)', () => {
    assert.ok(!html.includes('data-action-state'));
    assert.ok(!html.includes('data-action-report'));
    assert.ok(html.includes('<save-bar'));
  });
});
