import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { exampleDisplay } from '../../editor/assets/js/blocks/example-display.js';
import { exampleModel, examplesAvailable } from '../../editor/assets/js/examples-client.js';

const win = parseHTML('<!doctype html><html><body></body></html>');
let saved, renderExample;
before(async () => {
  saved = { document: globalThis.document, fetch: globalThis.fetch };
  globalThis.document = win.document;
  ({ renderExample } = await import('../../editor/assets/js/blocks/example-view.js'));
});
after(() => { globalThis.document = saved.document; globalThis.fetch = saved.fetch; });

describe('renderExample', () => {
  it('keeps hostile text literal: no elements come out of the file', () => {
    const t = '</code-block><script>alert(1)</script> & </textarea>';
    const model = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.html' }, files: { '/x.html': { text: t } } });
    const box = renderExample(model);
    assert.equal(box.querySelector('script'), null);
    assert.equal(box.querySelector('code-block'), null);
    assert.equal(box.querySelector('.pm-example-text').textContent, t);
  });
  it('marks highlighted lines', () => {
    const model = exampleDisplay({ tag: 'code-block', attrs: { src: '/x.js', 'highlight-lines': '2' }, files: { '/x.js': { text: 'a\nb' } } });
    const rows = [...renderExample(model).querySelectorAll('.pm-example-line')];
    assert.deepEqual(rows.map((r) => r.hasAttribute('data-marked')), [false, true]);
  });
  it('a missing file shows its error text', () => {
    const box = renderExample(exampleDisplay({ tag: 'code-block', attrs: { src: '/x.js' }, files: { '/x.js': null } }));
    assert.equal(box.querySelector('.pm-example-error').textContent, 'File not found: /x.js');
  });
  it('a browser window shows the note for a server-side page and no Open link', () => {
    const box = renderExample(exampleDisplay({ tag: 'browser-window', attrs: { src: '/a.php' }, files: { '/a.php': { text: '<?php' } } }), { openHref: 'http://p/a.php' });
    assert.equal(box.querySelector('.pm-example-note').textContent, "Runs on the live server; the preview can't run it");
    assert.equal(box.querySelector('.pm-example-open'), null);
  });
  it('a browser window on .html has an Open link to the preview', () => {
    const box = renderExample(exampleDisplay({ tag: 'browser-window', attrs: { src: '/a.html' }, files: { '/a.html': { text: 'x' } } }), { openHref: 'http://p/a.html' });
    assert.equal(box.querySelector('.pm-example-open').getAttribute('href'), 'http://p/a.html');
  });
  it('nothing for a block with no file', () => {
    assert.equal(renderExample(null), null);
  });
});

describe('exampleModel', () => {
  it('reads the files through the site API; a 404 is File not found', async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      if (String(url).includes('gone')) return Response.json({ error: 'nope' }, { status: 404 });
      return Response.json({ address: '/e/a.js', text: 'one\ntwo' });
    };
    const ok = await exampleModel('code-block', { src: '/e/a.js', lines: '2' }, 's1');
    assert.equal(urls[0], '/api/sites/s1/examples/file?path=%2Fe%2Fa.js');
    assert.deepEqual(ok.lines, [{ n: 2, text: 'two', marked: false }]);
    const gone = await exampleModel('code-block', { src: '/e/gone.js' }, 's1');
    assert.equal(gone.error, 'File not found: /e/gone.js');
  });
  it('without a site: nothing, and nothing fetched', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return Response.json({}); };
    assert.equal(await exampleModel('code-block', { src: '/e/a.js' }, null), null);
    assert.equal(examplesAvailable(null), false);
    assert.equal(called, false);
  });
  it('a block with no file attribute: nothing', async () => {
    assert.equal(await exampleModel('code-block', {}, 's1'), null);
  });
  it('a browser window on an external URL reads nothing and has no error', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return Response.json({}); };
    const d = await exampleModel('browser-window', { src: 'https://example.com/' }, 's1');
    assert.equal(called, false);
    assert.equal(d.error, undefined);
    assert.equal(d.open, true);
  });
  it('a browser window on a folder reads the list to find its index.html', async () => {
    globalThis.fetch = async (url) => (String(url).endsWith('/examples')
      ? Response.json({ files: [{ address: '/n/03/index.html' }] })
      : Response.json({ error: 'nope' }, { status: 404 }));
    for (const src of ['/n/03/', '/n/03']) {
      const d = await exampleModel('browser-window', { src }, 's1');
      assert.equal(d.error, undefined, src);
      assert.equal(d.open, true);
    }
    assert.equal((await exampleModel('browser-window', { src: '/n/04/' }, 's1')).error, 'File not found: /n/04/');
  });
  it('a browser window on a folder or external URL renders the address and an Open link, no error', () => {
    const folder = renderExample(exampleDisplay({ tag: 'browser-window', attrs: { src: '/n/' }, files: { '/n/': null }, addresses: ['/n/index.html'] }), { openHref: 'http://p/n/' });
    assert.equal(folder.querySelector('.pm-example-error'), null);
    assert.equal(folder.querySelector('.pm-example-open').getAttribute('href'), 'http://p/n/');
    const ext = renderExample(exampleDisplay({ tag: 'browser-window', attrs: { src: 'https://e.test/' }, files: {} }), { openHref: 'https://e.test/' });
    assert.equal(ext.querySelector('.pm-example-error'), null);
    assert.equal(ext.querySelector('.pm-example-open').getAttribute('href'), 'https://e.test/');
    assert.equal(ext.querySelector('.pm-example-address').textContent, 'https://e.test/');
  });
  it('a browser window on .js reads the list to find a package.json above it', async () => {
    globalThis.fetch = async (url) => (String(url).endsWith('/examples')
      ? Response.json({ files: [{ address: '/e/package.json' }, { address: '/e/n/a.js' }] })
      : Response.json({ text: 'x' }));
    const d = await exampleModel('browser-window', { src: '/e/n/a.js' }, 's1');
    assert.match(d.note, /live server/);
  });
});
