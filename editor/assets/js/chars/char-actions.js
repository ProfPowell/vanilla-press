/**
 * Which Emoji and Symbols pickers the page has mounted (chars/char-insert.js),
 * for what opens them: the `/` menus, the format toolbar's More, and the
 * shortcuts (`charKeymap`: Mod-Alt-e Emoji, Mod-Alt-s Symbol; free in both
 * editors' keymaps and not a browser default). One per page; null until mounted.
 *
 * @module editor/chars/char-actions
 */

export const EMOJI_KEY = 'Mod-Alt-e';
export const SYMBOL_KEY = 'Mod-Alt-s';

const isMac = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform || '');

/** @type {{ openEmoji(): void, openSymbols(): void }|null} */
let actions = null;

/** @param {{ openEmoji(): void, openSymbols(): void }|null} next */
export function setCharActions(next) {
  actions = next;
}

/** @returns {{ openEmoji(): void, openSymbols(): void }|null} */
export function charActions() {
  return actions;
}

/**
 * Whether a character can go at the selection: in text, within one block
 * (what `insertChar` needs).
 * @param {import('prosemirror-state').EditorState} state
 */
export function canInsertChar(state) {
  const { $from, $to } = state.selection;
  return $from.parent.inlineContent && $from.sameParent($to);
}

/**
 * A keymap key as the platform writes it: ⌘⌥E on a Mac, Ctrl+Alt+E elsewhere.
 * @param {string} key - e.g. 'Mod-Alt-e'
 * @param {boolean} [mac]
 */
export function shortcutLabel(key, mac = isMac) {
  const parts = key.split('-');
  const letter = parts.pop().toUpperCase();
  const names = mac
    ? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }
    : { Mod: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift' };
  const mods = parts.map((p) => names[p] || p);
  return mac ? mods.join('') + letter : [...mods, letter].join('+');
}

/** The same key for `aria-keyshortcuts` (Meta+Alt+E, Control+Alt+E). */
export function ariaShortcut(key, mac = isMac) {
  const parts = key.split('-');
  const letter = parts.pop().toUpperCase();
  const names = { Mod: mac ? 'Meta' : 'Control', Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift' };
  return [...parts.map((p) => names[p] || p), letter].join('+');
}

/** A command that opens a picker at the caret: false with no picker or no text place. */
const opener = (name) => (state) => {
  const a = charActions();
  if (!a || !canInsertChar(state)) return false;
  a[name]();
  return true;
};

/** The shortcuts, for each editor's keymap. */
export function charKeymap() {
  return { [EMOJI_KEY]: opener('openEmoji'), [SYMBOL_KEY]: opener('openSymbols') };
}
