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

describe('createSaveNow: never a second save while one is in flight', async () => {
  const { createSaveNow } = await import('../../editor/assets/js/save-now.js');
  function rig({ pending = false, status = 'saved', inFlight = null } = {}) {
    const st = { pending, status, inFlight, saves: 0, cancels: 0 };
    const run = createSaveNow({
      pending: () => st.pending,
      status: () => st.status,
      inFlight: () => st.inFlight,
      cancelTimer: () => { st.cancels++; st.pending = false; },
      save: () => { st.saves++; return Promise.resolve(true); },
    });
    return { st, run };
  }

  it('nothing waiting and saved: no save', async () => {
    const { st, run } = rig();
    await run();
    assert.equal(st.saves, 0);
  });

  it('a waiting auto-save runs now, once', async () => {
    const { st, run } = rig({ pending: true, status: 'unsaved' });
    await run();
    assert.equal(st.saves, 1);
    assert.equal(st.cancels, 1);
  });

  it('a save in flight with nothing newer: waits for it, sends nothing', async () => {
    let finish;
    const flight = new Promise((r) => { finish = r; });
    const { st, run } = rig({ status: 'saving', inFlight: flight });
    const done = run();
    finish(true);
    await done;
    assert.equal(st.saves, 0);
  });

  it('edits made during a save in flight: saved once that save is done (not alongside it)', async () => {
    let finish;
    const flight = new Promise((r) => { finish = r; });
    const { st, run } = rig({ pending: true, status: 'unsaved', inFlight: flight });
    const done = run();
    await Promise.resolve();
    assert.equal(st.saves, 0); // not while the first is in flight
    st.inFlight = null;
    finish(true);
    await done;
    assert.equal(st.saves, 1);
  });

  it('a failed save (error status) is tried again', async () => {
    const { st, run } = rig({ status: 'error' });
    await run();
    assert.equal(st.saves, 1);
  });
});
