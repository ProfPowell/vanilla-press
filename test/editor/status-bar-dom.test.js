import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

// The status bar in a real DOM (linkedom).
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node'];
const saved = {};
let bar;

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  await import('../../editor/assets/js/components/status-bar.js');
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

function fresh() {
  win.document.body.innerHTML = '<status-bar></status-bar>';
  bar = win.document.querySelector('status-bar');
  return bar;
}
const item = (name) => bar.querySelector(`[data-status-${name}]`);

describe('status bar', () => {
  it('the save item is a polite status region', () => {
    fresh();
    assert.equal(item('save').getAttribute('role'), 'status');
    assert.equal(item('save').getAttribute('aria-live'), 'polite');
  });

  it('save states; red only for error and conflict', () => {
    fresh().setSave('saving');
    assert.equal(item('save').textContent, 'Saving…');
    assert.equal(item('save').classList.contains('error'), false);
    bar.setSave('saved', 'Removed x.');
    assert.equal(item('save').textContent, 'Saved · Removed x.');
    bar.setSave('conflict');
    assert.equal(item('save').textContent, 'Changed on disk: see Settings');
    assert.equal(item('save').classList.contains('error'), true);
    bar.setSave('error', '<b>no</b>');
    assert.equal(item('save').textContent, '<b>no</b>');
    assert.equal(item('save').querySelector('b'), null);
    bar.setSave('unsaved');
    assert.equal(item('save').classList.contains('error'), false);
  });

  it('GitHub: not connected is grey, not pushed and a failed backup are red, null hides it', () => {
    fresh().setGitHub('not-connected');
    assert.equal(item('github').hidden, false);
    assert.equal(item('github').textContent, 'GitHub: not connected');
    assert.equal(item('github').classList.contains('error'), false);
    bar.setGitHub('not-pushed');
    assert.equal(item('github').textContent, 'GitHub: not pushed');
    assert.equal(item('github').classList.contains('error'), true);
    bar.setGitHub('error', 'rejected');
    assert.equal(item('github').textContent, 'Saved, but not backed up: rejected');
    assert.equal(item('github').classList.contains('error'), true);
    bar.setGitHub('connected');
    assert.equal(item('github').classList.contains('error'), false);
    bar.setGitHub(null);
    assert.equal(item('github').hidden, true);
  });

  it('counts', () => {
    fresh().setCounts({ words: 2140, characters: 12903, minutes: 10 });
    assert.equal(item('counts').textContent, '2,140 words · 12,903 characters · 10 min read');
  });

  it('live: shown at the far right; null hides it', () => {
    fresh().setLive('live', 'friends');
    assert.equal(item('live').hidden, false);
    assert.equal(item('live').textContent, 'Live (friends)');
    assert.equal(bar.lastElementChild, item('live'));
    bar.setLive(null);
    assert.equal(item('live').hidden, true);
  });

  it('starts with GitHub and Live hidden (vp serve never sets them)', () => {
    fresh();
    assert.equal(item('github').hidden, true);
    assert.equal(item('live').hidden, true);
  });

  it('separators only between shown items: never before the first one shown', () => {
    fresh().setCounts({ words: 1, characters: 1, minutes: 1 });
    const seps = () => ['save', 'github', 'counts'].filter((n) => item(n).hasAttribute('data-sep'));
    assert.deepEqual(seps(), []); // the save item is empty: counts comes first
    bar.setSave('saved');
    assert.deepEqual(seps(), ['counts']);
    bar.setGitHub('connected');
    assert.deepEqual(seps(), ['github', 'counts']);
    bar.setGitHub(null);
    assert.deepEqual(seps(), ['counts']);
    bar.setLive('draft');
    assert.equal(item('live').hasAttribute('data-sep'), false);
  });

  it('the save item stays in the page even when empty (the live region is kept)', () => {
    fresh();
    assert.equal(item('save').hidden, false);
  });
});
