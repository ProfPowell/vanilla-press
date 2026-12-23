import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { EditorState } from 'prosemirror-state';
import { schema as s } from '../../editor/assets/js/schema.js';

const { window: win } = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'Event'];
const saved = {};
let CalloutView;
before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  ({ CalloutView } = await import('../../editor/assets/js/blocks/callout-view.js'));
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

/** Choose `value` in a <select> (linkedom's value is read-only). */
function choose(select, value) {
  for (const o of select.querySelectorAll('option')) {
    if (o.getAttribute('value') === value) o.setAttribute('selected', ''); else o.removeAttribute('selected');
  }
}

function setup() {
  const p = (t) => s.nodes.paragraph.create(null, s.text(t));
  const doc = s.topNodeType.create(null, [
    s.nodes.title.create(null, s.text('T')), p('a'), s.nodes.callout.create({ variant: 'note' }, [p('inside')]), p('b'),
  ]);
  let at = null;
  doc.descendants((n, pos) => { if (n.type.name === 'callout') at = pos; });
  const view = { state: EditorState.create({ doc }), dispatch(tr) { this.state = this.state.apply(tr); }, focus() {} };
  const cv = new CalloutView(view.state.doc.nodeAt(at), view, () => at);
  return { view, cv };
}

describe('Note (callout) style picker', () => {
  it('offers Plain text after the four styles', () => {
    const { cv } = setup();
    const options = [...cv.dom.querySelectorAll('.variant-select option')].map((o) => o.textContent.trim());
    assert.deepEqual(options, ['note', 'tip', 'warning', 'danger', 'Plain text (no box)']);
  });

  it('choosing Plain text removes the box and keeps its text as normal paragraphs', () => {
    const { view, cv } = setup();
    const select = cv.dom.querySelector('.variant-select');
    choose(select, 'plain');
    select.dispatchEvent(new win.Event('change'));
    assert.equal(view.state.doc.toString(), 'doc(title("T"), paragraph("a"), paragraph("inside"), paragraph("b"))');
  });

  it('choosing a style still changes the variant', () => {
    const { view, cv } = setup();
    const select = cv.dom.querySelector('.variant-select');
    choose(select, 'tip');
    select.dispatchEvent(new win.Event('change'));
    let variant = null;
    view.state.doc.descendants((n) => { if (n.type.name === 'callout') variant = n.attrs.variant; });
    assert.equal(variant, 'tip');
  });
});
