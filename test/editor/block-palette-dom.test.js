import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';

// The "/" block menu in a real DOM (linkedom): which option Enter would pick
// must be visible and announced as the writer types or uses the arrow keys.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'Node'];
const saved = {};
let palette;

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  win.HTMLElement.prototype.scrollIntoView ??= function scrollIntoView() {}; // linkedom has no layout
  const { BlockPalette } = await import('../../editor/assets/js/components/block-palette.js');
  palette = new BlockPalette();
  palette.render();
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

const options = () => [...palette.el.querySelectorAll('.palette-item')];
const selectedIndex = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true');

describe('block menu: the option Enter would pick', () => {
  it('is a listbox of options, the first one selected', () => {
    assert.equal(palette.el.getAttribute('role'), 'listbox');
    assert.ok(options().length > 2);
    assert.ok(options().every((o) => o.getAttribute('role') === 'option' && o.id));
    assert.equal(selectedIndex(), 0);
    assert.equal(options().filter((o) => o.getAttribute('aria-selected') === 'true').length, 1);
  });

  it('moves with the arrow keys, and only one option is selected', () => {
    palette.moveDown();
    palette.moveDown();
    assert.equal(selectedIndex(), 2);
    assert.ok(options()[2].classList.contains('selected'));
    assert.equal(options().filter((o) => o.classList.contains('selected')).length, 1);
    palette.moveUp();
    assert.equal(selectedIndex(), 1);
  });

  it('starts again at the first match when the filter changes', () => {
    palette.filter = 'list';
    palette.selected = 0;
    palette.render();
    assert.equal(selectedIndex(), 0);
    assert.match(options()[0].textContent, /list/i);
  });
});

describe('block menu: a resting mouse pointer', () => {
  it('does not take the selection when the menu opens or scrolls under it', () => {
    palette.filter = '';
    palette.selected = 0;
    palette.render();
    // A still pointer that options pass under fires mouseenter/mouseover, not mousemove
    options()[2].dispatchEvent(new win.Event('mouseenter'));
    options()[2].dispatchEvent(new win.Event('mouseover', { bubbles: true }));
    assert.equal(selectedIndex(), 0);
    palette.moveDown();
    assert.equal(selectedIndex(), 1);
  });

  it('a moving pointer does select the option under it', () => {
    options()[3].dispatchEvent(new win.Event('mousemove', { bubbles: true }));
    assert.equal(selectedIndex(), 3);
  });
});

describe('block menu css', () => {
  const css = readFileSync(new URL('../../editor/assets/css/_palette.css', import.meta.url), 'utf8');
  it('the selected option stands out from the menu, not the page background', () => {
    const rule = css.match(/\.block-palette \.palette-item\.selected\s*\{([^}]*)\}/);
    assert.ok(rule, 'a rule of its own for .selected');
    assert.match(rule[1], /--color-interactive/);
    assert.doesNotMatch(rule[1], /var\(--color-background\)/);
  });
  it('a resting pointer leaves no second highlight (no :hover tint)', () => {
    assert.doesNotMatch(css, /\.palette-item:hover/);
  });
  it('forced-colors mode still shows it', () => {
    assert.match(css, /@media \(forced-colors: active\)[\s\S]*\.palette-item\.selected/);
  });
});

describe('block menu: Emoji and Symbol', () => {
  let schema; let fromBlockAst; let EditorState; let TextSelection; let setCharActions; let savedWindow;
  before(async () => {
    ({ schema } = await import('../../editor/assets/js/schema.js'));
    ({ fromBlockAst } = await import('../../editor/assets/js/ast.js'));
    ({ EditorState, TextSelection } = await import('prosemirror-state'));
    ({ setCharActions } = await import('../../editor/assets/js/chars/char-actions.js'));
    // open() follows scrolling and resizing; linkedom has no layout
    savedWindow = globalThis.window;
    globalThis.window = { addEventListener() {}, removeEventListener() {}, innerHeight: 800 };
  });
  after(() => { globalThis.window = savedWindow; });

  /** A post whose body is a paragraph holding the typed `/`, the caret after it; and a fake view. */
  function slashView() {
    const doc = fromBlockAst([
      { type: 'paragraph', children: [{ type: 'text', value: 'Before' }] },
      { type: 'paragraph', children: [{ type: 'text', value: '/' }] },
    ], schema, { title: 'T' });
    let slashAt = null;
    doc.descendants((node, pos) => { if (node.isText && node.text === '/') slashAt = pos; });
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, slashAt + 1) });
    const view = {
      get state() { return state; },
      dispatch(tr) { state = state.apply(tr); },
      focus() {}, coordsAtPos: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    };
    return { view, slashAt, get state() { return state; } };
  }

  for (const [query, label, opener] of [['emo', 'Emoji…', 'openEmoji'], ['symb', 'Symbol…', 'openSymbols']]) {
    it(`"${query}" lists ${label}; choosing it opens the picker at the caret, with no "/${query}" left`, () => {
      const calls = [];
      setCharActions({ openEmoji: () => calls.push('openEmoji'), openSymbols: () => calls.push('openSymbols') });
      try {
        const ctx = slashView();
        palette.open(ctx.view, ctx.slashAt);
        for (const ch of query) palette.updateFilter(ch);
        assert.equal(options()[0].querySelector('.palette-label').textContent, label);
        let caretWhenRun = null;
        const real = { openEmoji: () => { caretWhenRun = ctx.state.selection; calls.push('openEmoji'); },
          openSymbols: () => { caretWhenRun = ctx.state.selection; calls.push('openSymbols'); } };
        setCharActions(real);
        palette.selectCurrent();
        assert.deepEqual(calls, [opener]);
        assert.equal(palette.visible, false);
        const body = ctx.state.doc.child(2);
        assert.equal(body.type.name, 'paragraph');
        assert.equal(body.textContent, '');
        assert.doesNotMatch(ctx.state.doc.textContent, /\//);
        // The caret stays in that (now empty) paragraph, where the character goes
        assert.ok(caretWhenRun.empty);
        assert.equal(caretWhenRun.$from.parent, body);
      } finally {
        setCharActions(null);
      }
    });
  }

  it('from a block\'s + handle: a new empty paragraph after it takes the caret', () => {
    const calls = [];
    setCharActions({ openEmoji: () => calls.push('openEmoji'), openSymbols: () => {} });
    try {
      const ctx = slashView();
      const after = ctx.state.doc.child(0).nodeSize + ctx.state.doc.child(1).nodeSize;
      palette.open(ctx.view, after, { insertAfter: after });
      palette.insertBlock(palette._allEntries.find((e) => e.id === 'emoji'));
      assert.deepEqual(calls, ['openEmoji']);
      assert.equal(ctx.state.doc.child(1).textContent, 'Before');
      assert.equal(ctx.state.doc.child(2).textContent, '');
      assert.equal(ctx.state.selection.$from.parent, ctx.state.doc.child(2));
    } finally {
      setCharActions(null);
    }
  });

  it('each entry shows its shortcut', async () => {
    const { shortcutLabel, EMOJI_KEY, SYMBOL_KEY } = await import('../../editor/assets/js/chars/char-actions.js');
    setCharActions({ openEmoji() {}, openSymbols() {} });
    try {
      const byId = (id) => palette._allEntries.find((e) => e.id === id);
      assert.ok(byId('emoji').description.includes(shortcutLabel(EMOJI_KEY)));
      assert.ok(byId('symbol').description.includes(shortcutLabel(SYMBOL_KEY)));
    } finally {
      setCharActions(null);
    }
  });

  it('is not offered when no picker is mounted', () => {
    setCharActions(null);
    assert.ok(!palette._allEntries.some((e) => e.id === 'emoji' || e.id === 'symbol'));
  });
});
