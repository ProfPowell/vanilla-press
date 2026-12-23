import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRouter } from '../../src/server/router.js';
import { mountExampleRoutes } from '../../src/app/examples-routes.js';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { saveDocument } from '../../src/store/content.js';
import { usedOn } from '../../src/app/examples.js';

describe('examples routes', () => {
  let site, server, base, db;
  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-examples-routes-'));
    mkdirSync(join(site, 'src/examples'), { recursive: true });
    writeFileSync(join(site, 'src/examples/a.js'), 'let a = 1;');
    writeFileSync(join(site, 'config-secret.txt'), 'no');
    db = new Database(':memory:');
    migrate(db);
    const doc = (id, title, collection, blocks, regions) => saveDocument(db, {
      id, meta: { title, slug: id, collection, status: 'draft' }, blocks, ...(regions ? { regions } : {}),
    });
    doc('p1', 'Uses component', 'pages', [{ type: 'component', tag: 'code-block', attrs: { src: '/examples/a.js' } }]);
    doc('p2', 'Uses raw html', 'posts', [{ type: 'component', tag: 'div', value: '<p><browser-window src="/examples/a.js" url="/x"></browser-window></p>', wrap: 'template' }]);
    doc('p3', 'Nested in a region', 'pages', [], { footer: [{ type: 'component', tag: 'code-playground', attrs: { 'js-src': '/examples/a.js' }, children: [] }] });
    doc('p4', 'Other page', 'pages', [{ type: 'component', tag: 'code-block', attrs: { src: '/examples/other.js' } }, { type: 'paragraph', children: [{ type: 'text', value: 'src="/examples/a.js"' }] }]);
    const router = createRouter();
    mountExampleRoutes(router, '/api/sites/s1', { ws: { siteDir: site }, db });
    server = createServer(async (req, res) => {
      if (!(await router.handle(req, res))) { res.statusCode = 404; res.end('{}'); }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}/api/sites/s1/examples`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    rmSync(site, { recursive: true, force: true });
  });

  it('GET lists roots and files', async () => {
    const res = await fetch(base);
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.deepEqual(d.roots, [{ dir: 'src/examples', at: '/examples/' }]);
    assert.equal(d.files[0].address, '/examples/a.js');
    assert.equal(d.truncated, false);
  });
  it('GET file returns text', async () => {
    const res = await fetch(`${base}/file?path=${encodeURIComponent('/examples/a.js')}`);
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.equal(d.text, 'let a = 1;');
    assert.equal(d.address, '/examples/a.js');
    assert.equal(d.size, 10);
    assert.equal(d.abs, join(realpathSync(site), 'src/examples/a.js'));
  });
  it('404 for missing, 400 for traversal and missing path', async () => {
    assert.equal((await fetch(`${base}/file?path=${encodeURIComponent('/examples/z.js')}`)).status, 404);
    assert.equal((await fetch(`${base}/file?path=/examples/%2e%2e/%2e%2e/config-secret.txt`)).status, 400);
    assert.equal((await fetch(`${base}/file?path=${encodeURIComponent('/examples/../../config-secret.txt')}`)).status, 400);
    const bad = await fetch(`${base}/file`);
    assert.equal(bad.status, 400);
    assert.equal(typeof (await bad.json()).error, 'string');
  });

  it('GET used lists the pages that refer to the example, and no others', async () => {
    const res = await fetch(`${base}/used?path=${encodeURIComponent('/examples/a.js')}`);
    assert.equal(res.status, 200);
    const { pages } = await res.json();
    assert.deepEqual(pages.map((p) => p.id).sort(), ['p1', 'p2', 'p3']);
    assert.deepEqual(pages.find((p) => p.id === 'p1'), { id: 'p1', title: 'Uses component', collection: 'pages' });
    assert.equal(pages.find((p) => p.id === 'p2').collection, 'posts');
  });
  it('used is empty for an unreferenced example; 400 without a path', async () => {
    assert.deepEqual(await (await fetch(`${base}/used?path=${encodeURIComponent('/examples/none.js')}`)).json(), { pages: [] });
    assert.equal((await fetch(`${base}/used`)).status, 400);
  });
  it('usedOn finds the same pages directly', () => {
    assert.deepEqual(usedOn(db, '/examples/other.js').map((p) => p.id), ['p4']);
  });
});
