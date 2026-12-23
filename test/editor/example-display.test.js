import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exampleDisplay, parseLines, exampleFilter, SERVER_NOTE } from '../../editor/assets/js/blocks/example-display.js';

describe('parseLines', () => {
  it('reads N, N-M and N-', () => {
    assert.deepEqual(parseLines('12', 40), { start: 12, end: 12 });
    assert.deepEqual(parseLines('12-30', 40), { start: 12, end: 30 });
    assert.deepEqual(parseLines('12-', 40), { start: 12, end: 40 });
  });
  it('throws past the end, for start > end, and for bad specs', () => {
    assert.throws(() => parseLines('41', 40), /past the end/i);
    assert.throws(() => parseLines('30-50', 40), /past the end/i);
    assert.throws(() => parseLines('12-', 10), /past the end/i);
    assert.throws(() => parseLines('30-12', 40), /after the end/i);
    assert.throws(() => parseLines('0', 40), /Lines/);
    assert.throws(() => parseLines('a-b', 40), /Lines/);
    assert.throws(() => parseLines('', 40), /Lines/);
  });
});

const text = ['one', 'two', 'three', 'four', 'five'].join('\n');

describe('exampleDisplay: listing', () => {
  it('slices lines and marks highlight-lines by the file numbers', () => {
    const d = exampleDisplay({
      tag: 'code-block',
      attrs: { src: '/x.js', lines: '2-4', 'highlight-lines': '3,5' },
      files: { '/x.js': { text } },
    });
    assert.equal(d.kind, 'listing');
    assert.equal(d.address, '/x.js');
    assert.deepEqual(d.lines, [
      { n: 2, text: 'two', marked: false },
      { n: 3, text: 'three', marked: true },
      { n: 4, text: 'four', marked: false },
    ]);
  });
  it('shows every line without lines, and drops one trailing newline', () => {
    const d = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.js' }, files: { '/x.js': { text: 'a\nb\n' } } });
    assert.equal(d.lines.length, 2);
  });
  it('keeps </code-block>, <script> and & literal', () => {
    const t = '</code-block><script>alert(1)</script> & </textarea>';
    const d = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.html' }, files: { '/x.html': { text: t } } });
    assert.equal(d.lines[0].text, t);
  });
  it('a missing file is an error with the exact words', () => {
    const d = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.js' }, files: { '/x.js': null } });
    assert.equal(d.error, 'File not found: /x.js');
  });
  it('a bad lines spec is an error', () => {
    const d = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.js', lines: '9' }, files: { '/x.js': { text } } });
    assert.match(d.error, /past the end/i);
  });
  it('no src: nothing to show', () => {
    assert.equal(exampleDisplay({ tag: 'code-block', attrs: {}, files: {} }), null);
    assert.equal(exampleDisplay({ tag: 'qr-code', attrs: { src: '/x' }, files: {} }), null);
  });
});

describe('exampleDisplay: browser window', () => {
  const win = (src, files = { [src]: { text: 'x' } }, addresses) => exampleDisplay({ tag: 'browser-window', attrs: { src }, files, addresses });
  it('.php, .pl, .py and .cgi run on the live server', () => {
    for (const ext of ['php', 'pl', 'py', 'cgi']) {
      const d = win(`/e/a.${ext}`);
      assert.equal(d.note, "Runs on the live server; the preview can't run it");
      assert.equal(d.note, SERVER_NOTE);
      assert.equal(d.open, false);
    }
  });
  it('.mjs and .cjs are Node examples; .js is when a package.json is in its folder or above', () => {
    assert.equal(win('/e/a.mjs').note, SERVER_NOTE);
    assert.equal(win('/e/a.cjs').note, SERVER_NOTE);
    assert.equal(win('/e/n/a.js', undefined, ['/e/n/a.js', '/e/package.json']).note, SERVER_NOTE);
    assert.equal(win('/e/n/a.js', undefined, ['/e/n/a.js', '/e/n/package.json']).note, SERVER_NOTE);
    assert.equal(win('/e/n/a.js', undefined, ['/e/n/a.js', '/e/other/package.json']).note, undefined);
    assert.equal(win('/e/n/a.js').note, undefined);
  });
  it('.html has no note and an Open link', () => {
    const d = win('/e/a.html');
    assert.equal(d.note, undefined);
    assert.equal(d.open, true);
    assert.equal(d.kind, 'browser');
  });
  it('a folder with an index.html in the list is fine: address, Open link, no error', () => {
    for (const src of ['/e/n/', '/e/n']) {
      for (const f of [null, { error: 'That is not a file' }]) {
        const d = win(src, { [src]: f }, ['/e/n/index.html', '/e/n/a.js']);
        assert.equal(d.error, undefined, src);
        assert.equal(d.address, src);
        assert.equal(d.open, true);
        assert.equal(d.note, undefined);
      }
    }
  });
  it('a folder without an index.html in the list is still File not found', () => {
    assert.equal(win('/e/n/', { '/e/n/': null }, ['/e/n/a.js']).error, 'File not found: /e/n/');
  });
  it('an external URL: shown with an Open link, never an error, no file read', () => {
    for (const src of ['https://example.com/x', 'http://example.com']) {
      const d = win(src, {});
      assert.equal(d.error, undefined);
      assert.equal(d.open, true);
      assert.equal(d.external, true);
      assert.equal(d.address, src);
    }
  });
  it('a missing file is an error', () => {
    assert.equal(win('/e/a.html', { '/e/a.html': null }).error, 'File not found: /e/a.html');
  });
});

describe('exampleDisplay: playground and terminal', () => {
  it('playground shows each file it names, a missing one as an error', () => {
    const d = exampleDisplay({
      tag: 'code-playground',
      attrs: { 'html-src': '/a.html', 'js-src': '/a.js' },
      files: { '/a.html': { text: '<p>' }, '/a.js': null },
    });
    assert.equal(d.kind, 'playground');
    assert.deepEqual(d.parts.map((p) => [p.attr, p.address, p.text, p.error]), [
      ['html-src', '/a.html', '<p>', undefined],
      ['js-src', '/a.js', undefined, 'File not found: /a.js'],
    ]);
  });
  it('terminal shows the session text', () => {
    const d = exampleDisplay({ tag: 'terminal-window', attrs: { 'session-src': '/s.session' }, files: { '/s.session': { text: '$ ls' } } });
    assert.equal(d.kind, 'terminal');
    assert.equal(d.text, '$ ls');
    assert.equal(exampleDisplay({ tag: 'terminal-window', attrs: { 'session-src': '/s.session' }, files: { '/s.session': null } }).error, 'File not found: /s.session');
  });
});

describe('exampleFilter', () => {
  it('listing takes any file', () => {
    assert.ok(exampleFilter('code-block', 'src')('/x/anything.rs'));
  });
  it('browser window takes pages and server-side scripts', () => {
    const f = exampleFilter('browser-window', 'src');
    for (const a of ['/a.html', '/a.htm', '/a.php', '/a.pl', '/a.py', '/a.cgi', '/d/index.html']) assert.ok(f(a), a);
    assert.ok(!f('/a.css'));
    assert.ok(!f('/a.js'));
  });
  it('playground by attribute', () => {
    assert.ok(exampleFilter('code-playground', 'html-src')('/a.html'));
    assert.ok(!exampleFilter('code-playground', 'html-src')('/a.css'));
    assert.ok(exampleFilter('code-playground', 'css-src')('/a.css'));
    assert.ok(exampleFilter('code-playground', 'js-src')('/a.js'));
    assert.ok(!exampleFilter('code-playground', 'js-src')('/a.html'));
  });
  it('terminal takes .session and .txt', () => {
    const f = exampleFilter('terminal-window', 'session-src');
    assert.ok(f('/a.session') && f('/a.txt'));
    assert.ok(!f('/a.js'));
  });
});
