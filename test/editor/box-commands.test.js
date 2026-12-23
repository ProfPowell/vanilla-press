import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, TextSelection } from 'prosemirror-state';
import { schema as s } from '../../editor/assets/js/schema.js';
import {
  backspaceOutOfBox, deleteEmptyBox, liftOutOfBox, unwrapBoxAt, emptyCodeBlockToParagraph,
} from '../../editor/assets/js/box-commands.js';

const p = (t) => s.nodes.paragraph.create(null, t ? s.text(t) : null);
const doc = (...body) => s.topNodeType.create(null, [s.nodes.title.create(null, s.text('T')), ...body]);
const note = (...kids) => s.nodes.callout.create({ variant: 'note' }, kids);
const fold = (...kids) => s.nodes.collapsible.create({ summary: 'More' }, kids);

/** Position inside the first textblock of the first node named `type`, at `offset`. */
function inside(d, type, offset = 0) {
  let pos = null;
  d.descendants((n, at) => {
    if (pos != null) return false;
    if (n.type.name === type) {
      n.descendants((c, cAt) => {
        if (pos == null && c.isTextblock) pos = at + 1 + cAt + 1 + offset;
      });
      if (pos == null && n.isTextblock) pos = at + 1 + offset;
      return false;
    }
    return true;
  });
  return pos;
}

function run(cmd, d, pos) {
  let st = EditorState.create({ doc: d, selection: TextSelection.create(d, pos) });
  const handled = cmd(st, (tr) => { st = st.apply(tr); });
  return { handled, doc: st.doc.toString(), state: st };
}

describe('box commands (Note, collapsible, code block)', () => {
  it('Backspace in an empty Note removes the box and leaves an empty paragraph with the cursor', () => {
    const d = doc(p('before'), note(p()), p('after'));
    const r = run(backspaceOutOfBox, d, inside(d, 'callout'));
    assert.equal(r.handled, true);
    assert.equal(r.doc, 'doc(title("T"), paragraph("before"), paragraph, paragraph("after"))');
    assert.equal(r.state.selection.$from.parent.type.name, 'paragraph');
    assert.equal(r.state.selection.$from.parent.content.size, 0);
  });

  it('Backspace at the start of a Note with text moves that line out above the box', () => {
    const d = doc(p('before'), note(p('one'), p('two')), p('after'));
    const r = run(backspaceOutOfBox, d, inside(d, 'callout'));
    assert.equal(r.handled, true);
    assert.equal(r.doc, 'doc(title("T"), paragraph("before"), paragraph("one"), callout(paragraph("two")), paragraph("after"))');
    assert.equal(r.state.selection.$from.parent.textContent, 'one');
    assert.equal(r.state.selection.$from.parentOffset, 0);
  });

  it('Backspace on the only line of a Note with text unwraps it (no empty box left behind)', () => {
    const d = doc(p('before'), note(p('only')), p('after'));
    const r = run(backspaceOutOfBox, d, inside(d, 'callout'));
    assert.equal(r.doc, 'doc(title("T"), paragraph("before"), paragraph("only"), paragraph("after"))');
  });

  it('Backspace mid-line in a Note is left to the normal behaviour', () => {
    const d = doc(note(p('text')));
    assert.equal(run(backspaceOutOfBox, d, inside(d, 'callout', 2)).handled, false);
  });

  it('Backspace at the start of a second line in a Note is left to the normal behaviour (joins lines)', () => {
    const d = doc(note(p('one'), p('two')));
    let pos = null;
    d.descendants((n, at) => { if (n.type.name === 'paragraph' && n.textContent === 'two') pos = at + 1; });
    assert.equal(run(backspaceOutOfBox, d, pos).handled, false);
  });

  it('works for a collapsible section too', () => {
    const d = doc(p('before'), fold(p()), p('after'));
    assert.equal(run(backspaceOutOfBox, d, inside(d, 'collapsible')).doc,
      'doc(title("T"), paragraph("before"), paragraph, paragraph("after"))');
  });

  it('a Note as the first body block still unwraps (nothing moves above the title)', () => {
    const d = doc(note(p('first')));
    assert.equal(run(backspaceOutOfBox, d, inside(d, 'callout')).doc, 'doc(title("T"), paragraph("first"))');
  });

  it('Delete in an empty Note removes the box', () => {
    const d = doc(p('before'), note(p()), p('after'));
    const r = run(deleteEmptyBox, d, inside(d, 'callout'));
    assert.equal(r.handled, true);
    assert.equal(r.doc, 'doc(title("T"), paragraph("before"), paragraph, paragraph("after"))');
  });

  it('Delete in a Note with text is left to the normal behaviour', () => {
    const d = doc(note(p('x')));
    assert.equal(run(deleteEmptyBox, d, inside(d, 'callout')).handled, false);
  });

  it('Mod-[ (liftOutOfBox) takes the cursor line out of a Note, anywhere in the line', () => {
    const d = doc(note(p('one'), p('two'), p('three')));
    let pos = null;
    d.descendants((n, at) => { if (n.type.name === 'paragraph' && n.textContent === 'two') pos = at + 3; });
    const r = run(liftOutOfBox, d, pos);
    assert.equal(r.handled, true);
    assert.equal(r.doc, 'doc(title("T"), callout(paragraph("one")), paragraph("two"), callout(paragraph("three")))');
  });

  it('unwrapBoxAt replaces a Note with its content (Plain text)', () => {
    const d = doc(p('a'), note(p('one'), s.nodes.heading.create({ level: 2 }, s.text('h'))), p('b'));
    let at = null;
    d.descendants((n, pos) => { if (n.type.name === 'callout') at = pos; });
    const st = EditorState.create({ doc: d });
    const tr = unwrapBoxAt(st, at);
    assert.equal(st.apply(tr).doc.toString(), 'doc(title("T"), paragraph("a"), paragraph("one"), heading("h"), paragraph("b"))');
  });

  it('Backspace in an empty code block turns it into an empty paragraph', () => {
    const d = doc(p('a'), s.nodes.code_block.create(), p('b'));
    const r = run(emptyCodeBlockToParagraph, d, inside(d, 'code_block'));
    assert.equal(r.handled, true);
    assert.equal(r.doc, 'doc(title("T"), paragraph("a"), paragraph, paragraph("b"))');
  });

  it('Backspace in a code block with code is left to the normal behaviour', () => {
    const d = doc(s.nodes.code_block.create(null, s.text('x = 1')));
    assert.equal(run(emptyCodeBlockToParagraph, d, inside(d, 'code_block')).handled, false);
  });

  it('a list inside a Note is left to the list commands', () => {
    const li = s.nodes.list_item.create(null, p('item'));
    const d = doc(note(s.nodes.bullet_list.create(null, li)));
    let pos = null;
    d.descendants((n, at) => { if (pos == null && n.type.name === 'paragraph') pos = at + 1; });
    assert.equal(run(backspaceOutOfBox, d, pos).handled, false);
  });
});
