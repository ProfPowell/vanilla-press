/**
 * Which Emoji and Symbols pickers the page has mounted (chars/char-insert.js),
 * for the menus that open them: the `/` menus and the format toolbar's More.
 * One per page; null until mounted.
 *
 * @module editor/chars/char-actions
 */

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
