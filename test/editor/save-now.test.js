import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keydownHandler } from 'prosemirror-keymap';
import { saveNowKeys, isSaveKey } from '../../editor/assets/js/save-now.js';

const keyEvent = (init) => ({ key: 's', keyCode: 83, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });

describe('save now (Mod-s)', () => {
  it('Mod-s calls the save once and returns true (the browser does not open Save Page)', () => {
    let n = 0;
    const keys = saveNowKeys(() => { n++; });
    assert.equal(keys['Mod-s'](), true);
    assert.equal(n, 1);
  });

  it('bound as ProseMirror binds it: Ctrl+S (or Cmd+S on a Mac) runs it once', () => {
    let n = 0;
    const handle = keydownHandler(saveNowKeys(() => { n++; }));
    // prosemirror-keymap reads Mod as Cmd on a Mac and Ctrl elsewhere (navigator.platform)
    const mac = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    assert.equal(handle({}, keyEvent(mac ? { metaKey: true } : { ctrlKey: true })), true);
    assert.equal(n, 1);
    assert.equal(handle({}, keyEvent({})), false);
    assert.equal(n, 1);
  });

  it('isSaveKey: Cmd+S or Ctrl+S, not with Shift or Alt', () => {
    assert.equal(isSaveKey(keyEvent({ metaKey: true })), true);
    assert.equal(isSaveKey(keyEvent({ ctrlKey: true })), true);
    assert.equal(isSaveKey(keyEvent({ ctrlKey: true, key: 'S' })), true);
    assert.equal(isSaveKey(keyEvent({})), false);
    assert.equal(isSaveKey(keyEvent({ ctrlKey: true, shiftKey: true })), false);
    assert.equal(isSaveKey(keyEvent({ metaKey: true, altKey: true })), false);
    assert.equal(isSaveKey(keyEvent({ metaKey: true, key: 'a' })), false);
  });
});
