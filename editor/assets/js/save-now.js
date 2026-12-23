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
