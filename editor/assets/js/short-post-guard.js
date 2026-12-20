/**
 * ProseMirror guard for a short post (a note): its title line is hidden, so the
 * cursor and typing never go there, and what is pasted becomes plain paragraphs.
 *
 * @module editor/short-post-guard
 */

import { Plugin, TextSelection } from 'prosemirror-state';
import { Slice, Fragment } from 'prosemirror-model';
import { isShortPost } from './short-post.js';

const KEEP = new Set(['paragraph', 'figure']);

/** Text blocks of `node` as paragraphs (images stay). */
function flatten(node, schema, out) {
  if (KEEP.has(node.type.name)) out.push(node);
  else if (node.isTextblock) out.push(schema.nodes.paragraph.create(null, node.type.name === 'code_block' ? (node.textContent ? schema.text(node.textContent) : null) : node.content));
  else if (!node.isLeaf) node.forEach((child) => flatten(child, schema, out));
  return out;
}

/**
 * @param {() => { collection?: string }} getMeta - the open post's meta
 * @returns {Plugin}
 */
export function shortPostGuard(getMeta) {
  const active = () => isShortPost(getMeta());
  return new Plugin({
    // Text never lands in the title
    filterTransaction(tr, state) {
      if (!active() || !tr.docChanged) return true;
      const end = state.doc.firstChild.nodeSize - 1; // the title's closing token
      let ok = true;
      tr.mapping.maps.forEach((map, i) => {
        if (i > 0) return; // later steps are in the new doc's coordinates
        map.forEach((from) => { if (from >= 1 && from <= end) ok = false; });
      });
      return ok;
    },
    // A selection that reaches the title starts in the body instead
    appendTransaction(trs, oldState, newState) {
      if (!active()) return null;
      const doc = newState.doc;
      const start = doc.firstChild.nodeSize + 1;
      const { from, to } = newState.selection;
      if (from >= start || doc.childCount < 2) return null;
      const fix = TextSelection.between(doc.resolve(Math.min(start, doc.content.size)), doc.resolve(Math.max(to >= start ? to : start, Math.min(start, doc.content.size))));
      return newState.tr.setSelection(fix).setMeta('addToHistory', false);
    },
    props: {
      transformPasted(slice) {
        if (!active()) return slice;
        let plain = true;
        slice.content.forEach((n) => { if (!KEEP.has(n.type.name) && !n.isInline) plain = false; });
        if (plain) return slice;
        const out = [];
        slice.content.forEach((n) => flatten(n, n.type.schema, out));
        return new Slice(Fragment.from(out), 0, 0);
      },
    },
  });
}
