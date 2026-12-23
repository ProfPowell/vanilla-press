/**
 * ⌘S / Ctrl+S: save now (flush the debounced auto-save) instead of the
 * browser's Save Page. In the writing area the editor keymap takes it
 * (`saveNowKeys`); elsewhere on the page `isSaveKey` lets a keydown listener do so.
 * @module editor/save-now
 */

/**
 * The keymap entry: Mod-s runs `save` once and is always handled (true), so
 * ProseMirror stops the browser's own Save Page.
 * @param {() => unknown} save
 * @returns {{ 'Mod-s': () => true }}
 */
export function saveNowKeys(save) {
  return {
    'Mod-s': () => {
      save();
      return true;
    },
  };
}

/**
 * Whether a keydown is ⌘S or Ctrl+S (no Shift or Alt).
 * @param {{ key: string, metaKey: boolean, ctrlKey: boolean, altKey: boolean, shiftKey: boolean }} e
 * @returns {boolean}
 */
export function isSaveKey(e) {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === 's';
}

/**
 * The save-now action. Never sends a second save alongside one in flight:
 * with nothing newer waiting it just waits for that save; with newer edits
 * waiting it saves them once that save is done. Nothing waiting and saved:
 * nothing to send. A failed save (any other status) is tried again.
 * @param {Object} deps
 * @param {() => boolean} deps.pending - an auto-save timer is waiting
 * @param {() => string} deps.status - the editor's save status
 * @param {() => Promise<unknown>|null} deps.inFlight - the save (or create) under way
 * @param {() => void} deps.cancelTimer - drop the waiting auto-save
 * @param {() => Promise<unknown>} deps.save
 * @returns {() => Promise<unknown>}
 */
export function createSaveNow({ pending, status, inFlight, cancelTimer, save }) {
  return async function saveNow() {
    const running = inFlight();
    if (running) {
      if (!pending()) return running;
      try { await running; } catch { /* its own error is shown */ }
      if (inFlight()) return inFlight(); // the waiting auto-save fired meanwhile
    }
    if (!pending() && status() === 'saved') return undefined;
    cancelTimer();
    return save();
  };
}
