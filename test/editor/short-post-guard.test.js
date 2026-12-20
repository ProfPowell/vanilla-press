import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, TextSelection } from 'prosemirror-state';
import { Slice, Fragment } from 'prosemirror-model';
import { schema } from '../../editor/assets/js/schema.js';
import { fromBlockAst } from '../../editor/assets/js/ast.js';
import { shortPostGuard } from '../../editor/assets/js/short-post-guard.js';

const para = (text) => ({ type: 'paragraph', children: [{ type: 'text', value: text }] });
const stateFor = (collection, blocks = [para('Hello')]) => EditorState.create({
  doc: fromBlockAst(blocks, schema, { title: '' }),
  plugins: [shortPostGuard(() => ({ collection }))],
});
const bodyStart = (doc) => doc.firstChild.nodeSize + 1;

describe('short post: the hidden title never takes the cursor or text', () => {
  it('a selection moved into the title (ArrowUp, Backspace, Mod-a) stays in the body', () => {
    const state = stateFor('notes');
    const inBody = state.apply(state.tr.setSelection(TextSelection.create(state.doc, bodyStart(state.doc))));
    const up = inBody.apply(inBody.tr.setSelection(TextSelection.create(inBody.doc, 1)));
    assert.ok(up.selection.from >= bodyStart(up.doc), `selection at ${up.selection.from}`);
    const all = inBody.apply(inBody.tr.setSelection(TextSelection.create(inBody.doc, 1, inBody.doc.content.size - 1)));
    assert.ok(all.selection.from >= bodyStart(all.doc));
  });

  it('typing into the title changes nothing', () => {
    const state = stateFor('notes');
    const typed = state.applyTransaction(state.tr.insertText('x', 1)).state;
    assert.equal(typed.doc.firstChild.textContent, '');
  });

  it('another post keeps its title', () => {
    const state = stateFor('posts');
    const typed = state.apply(state.tr.insertText('x', 1));
    assert.equal(typed.doc.firstChild.textContent, 'x');
    const up = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    assert.equal(up.selection.from, 1);
  });

  it('pasted headings, lists, quotes and code become paragraphs', () => {
    const plugin = stateFor('notes').plugins[0];
    const heading = schema.nodes.heading.create({ level: 2 }, schema.text('Big'));
    const code = schema.nodes.code_block.create({ language: 'js' }, schema.text('x = 1'));
    const quote = schema.nodes.blockquote.create(null, schema.nodes.paragraph.create(null, schema.text('Said')));
    const out = plugin.props.transformPasted(new Slice(Fragment.from([heading, code, quote]), 0, 0));
    assert.deepEqual(out.content.content.map((n) => [n.type.name, n.textContent]), [['paragraph', 'Big'], ['paragraph', 'x = 1'], ['paragraph', 'Said']]);
    const plain = new Slice(Fragment.from(schema.nodes.paragraph.create(null, schema.text('Hi'))), 1, 1);
    assert.equal(plugin.props.transformPasted(plain), plain);
    const other = stateFor('posts').plugins[0];
    const same = new Slice(Fragment.from(heading), 0, 0);
    assert.equal(other.props.transformPasted(same), same);
  });
});
