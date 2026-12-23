import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', '_site-mode.css'), 'utf8');

/** The declarations of the rule whose selector list includes `selector`, or null. */
function ruleFor(selector) {
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
    if (selectors.includes(selector)) return m[2];
  }
  return null;
}

describe('editor site-mode css', () => {
  // VB styles `header` (and other elements) with a display, which beats the UA
  // [hidden] rule: without this the app header shows in `vp serve`.
  for (const selector of ['.site-header[hidden]', '.site-header button[hidden]', '.more-menu [role=menu][hidden]']) {
    it(`${selector} is display: none !important`, () => {
      const decls = ruleFor(selector);
      assert.ok(decls, `no rule for ${selector}`);
      assert.match(decls, /display:\s*none\s*!important/);
    });
  }
});

describe('editor prosemirror css', () => {
  const pm = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', '_prosemirror.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  it('hiding the selection for a selected block spares the fields inside it (figure Src/Alt, embed URL)', () => {
    const rules = [...pm.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /ProseMirror-hideselection/.test(m[1]) && /::selection/.test(m[1]));
    assert.ok(rules.length > 0, 'no hide-selection ::selection rule');
    for (const [, selector] of rules) assert.match(selector, /:not\(input,\s*textarea\)::selection/, selector.trim());
  });
});

describe('short-post composer css', () => {
  const pm = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', '_prosemirror.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  it('takes the editor column\'s full width (the site-mode pane centres its children, which shrinks them)', () => {
    const rule = [...pm.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) => m[1].trim() === '.short-composer');
    assert.ok(rule, 'no .short-composer rule');
    assert.match(rule[2], /(^|;)\s*inline-size:\s*100%/);
    assert.match(rule[2], /box-sizing:\s*border-box/);
  });
});

describe('status bar css', () => {
  const sb = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', '_status-bar.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector) => [...sb.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) => m[1].split(',').map((s) => s.trim()).includes(selector))?.[2] ?? null;
  it('is fixed to the bottom of the window, and the body keeps room for it', () => {
    assert.match(rule('status-bar'), /position:\s*fixed/);
    assert.match(rule('status-bar'), /inset-block-end:\s*0/);
    assert.match(rule('body:has(status-bar)'), /padding-block-end:\s*var\(--status-bar-h\)/);
  });
  it('a hidden item is display: none !important', () => {
    assert.match(rule('status-bar [hidden]'), /display:\s*none\s*!important/);
  });
  it('muted by default; red only for .error', () => {
    assert.match(rule('status-bar'), /color:\s*var\(--color-text-muted\)/);
    assert.match(rule('status-bar .error'), /color:\s*var\(--color-error-text\)/);
  });
  it('is imported by editor.css', () => {
    const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', 'editor.css'), 'utf8');
    assert.match(main, /@import "\.\/_status-bar\.css" layer\(editor\);/);
  });
});

describe('pickers host css', () => {
  const chars = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'editor', 'assets', 'css', '_chars.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  // The host is appended to the body, a flex column in both editors: in the flow it
  // took a 24px band above the status bar and shrank the editor.
  it('.char-insert-host takes no room in the page', () => {
    const rule = [...chars.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) => m[1].trim() === '.char-insert-host');
    assert.ok(rule, 'no .char-insert-host rule');
    assert.match(rule[2], /position:\s*fixed/);
    assert.match(rule[2], /block-size:\s*0/);
    assert.match(rule[2], /inline-size:\s*0/);
  });
});

describe('the message strip sits under the top bar', () => {
  const site = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = (selector) => [...site.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => m[1].split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]);
  const areas = (decls) => [...(decls.match(/grid-template-areas:([^;]*);/)?.[1] || '').matchAll(/"([^"]*)"/g)].map((m) => m[1].trim().split(/\s+/)[0]);
  // Without an area the strip was auto-placed in a row after the editor: at the bottom of the window.
  it('save-bar has the strip area', () => {
    assert.ok(rules('editor-shell.has-header > save-bar').some((d) => /grid-area:\s*strip/.test(d)));
  });
  for (const selector of ['editor-shell.has-header', 'editor-shell.has-header.settings-hidden']) {
    it(`${selector}: header, then strip, then the editor`, () => {
      const order = rules(selector).map(areas).find((a) => a.length);
      assert.deepEqual(order.slice(0, 3), ['header', 'strip', 'editor']);
    });
  }
  it('the phone layout keeps the strip under the header', () => {
    const phone = site.slice(site.indexOf('@media (max-width: 48rem)'));
    const m = phone.match(/editor-shell\.has-header\.settings-hidden\s*\{([^}]*)\}/);
    assert.deepEqual(areas(m[1]), ['header', 'strip', 'editor', 'sidebar']);
  });
});
