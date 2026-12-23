/**
 * Getting text out of a box. A Note (callout) or a collapsible section is a
 * box around ordinary blocks, marked `isolating` in the schema so typing never
 * merges it with its neighbours. That also means ProseMirror's own Backspace,
 * Delete and lift stop at its edge, so these commands do it instead:
 *
 * - `backspaceOutOfBox`: Backspace at the very start of a box's first line.
 *   An empty box goes, leaving an empty paragraph; otherwise that line moves
 *   out above the box (a box left with nothing in it goes too).
 * - `deleteEmptyBox`: Delete in a box that holds one empty line removes it.
 * - `liftOutOfBox`: Mod-[ takes the cursor's line out of the box, splitting
 *   the box around it when needed.
 * - `unwrapBoxAt`: the box's content replaces the box ("Plain text").
 * - `emptyCodeBlockToParagraph`: Backspace in an empty code block.
 *
 * Each returns false when it does not apply, so the normal commands run.
 *
 * @module editor/box-commands
 */
import { TextSelection } from 'prosemirror-state';

/** @typedef {import('prosemirror-state').Command} Command */

const BOXES = new Set(['callout', 'collapsible']);

/**
 * The box directly around the cursor's textblock, or null.
 * @returns {{ box: import('prosemirror-model').Node, boxPos: number, index: number }|null}
 */
function boxAround(state) {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.depth < 2) return null;
  const box = $from.node($from.depth - 1);
  if (!BOXES.has(box.type.name)) return null;
  return { box, boxPos: $from.before($from.depth - 1), index: $from.index($from.depth - 1) };
}

const isEmptyBox = (box) => box.childCount === 1 && box.firstChild.isTextblock && box.firstChild.content.size === 0;

/** Replace an empty box with an empty paragraph and put the cursor in it. */
function replaceWithEmptyParagraph(state, dispatch, boxPos, box) {
  if (!dispatch) return true;
  const tr = state.tr.replaceWith(boxPos, boxPos + box.nodeSize, state.schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, boxPos + 1));
  dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Take child `index` out of the box at `boxPos`: the box splits around it
 * (an empty part is dropped). The cursor stays `offset` into the moved block.
 */
function liftChild(state, dispatch, boxPos, box, index, offset) {
  if (!dispatch) return true;
  const before = [];
  const after = [];
  box.forEach((child, _, i) => { if (i < index) before.push(child); else if (i > index) after.push(child); });
  const child = box.child(index);
  const parts = [];
  if (before.length) parts.push(box.type.create(box.attrs, before, box.marks));
  parts.push(child);
  if (after.length) parts.push(box.type.create(box.attrs, after, box.marks));
  const tr = state.tr.replaceWith(boxPos, boxPos + box.nodeSize, parts);
  const childStart = boxPos + (before.length ? parts[0].nodeSize : 0);
  tr.setSelection(TextSelection.create(tr.doc, childStart + 1 + offset));
  dispatch(tr.scrollIntoView());
  return true;
}

/** @type {Command} */
export function backspaceOutOfBox(state, dispatch) {
  const at = boxAround(state);
  if (!at || at.index !== 0 || state.selection.$from.parentOffset !== 0) return false;
  if (isEmptyBox(at.box)) return replaceWithEmptyParagraph(state, dispatch, at.boxPos, at.box);
  return liftChild(state, dispatch, at.boxPos, at.box, 0, 0);
}

/** @type {Command} */
export function deleteEmptyBox(state, dispatch) {
  const at = boxAround(state);
  if (!at || !isEmptyBox(at.box)) return false;
  return replaceWithEmptyParagraph(state, dispatch, at.boxPos, at.box);
}

/** @type {Command} */
export function liftOutOfBox(state, dispatch) {
  const at = boxAround(state);
  if (!at) return false;
  return liftChild(state, dispatch, at.boxPos, at.box, at.index, state.selection.$from.parentOffset);
}

/**
 * A transaction that replaces the box at `pos` with its content.
 * @param {import('prosemirror-state').EditorState} state
 * @param {number} pos - the box's position
 * @returns {import('prosemirror-state').Transaction}
 */
export function unwrapBoxAt(state, pos) {
  const box = state.doc.nodeAt(pos);
  const tr = state.tr.replaceWith(pos, pos + box.nodeSize, box.content);
  const sel = TextSelection.findFrom(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size)), 1, true);
  if (sel) tr.setSelection(sel);
  return tr;
}

/** @type {Command} */
export function emptyCodeBlockToParagraph(state, dispatch) {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  const { $from } = selection;
  if ($from.parent.type.name !== 'code_block' || $from.parent.content.size !== 0) return false;
  if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(), state.schema.nodes.paragraph).scrollIntoView());
  return true;
}
