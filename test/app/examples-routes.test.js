import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRouter } from '../../src/server/router.js';
import { mountExampleRoutes } from '../../src/app/examples-routes.js';

describe('examples routes', () => {
  let site, server, base;
  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-examples-routes-'));
    mkdirSync(join(site, 'src/examples'), { recursive: true });
    writeFileSync(join(site, 'src/examples/a.js'), 'let a = 1;');
    writeFileSync(join(site, 'config-secret.txt'), 'no');
    const router = createRouter();
    mountExampleRoutes(router, '/api/sites/s1', { ws: { siteDir: site } });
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
  });
  it('404 for missing, 400 for traversal and missing path', async () => {
    assert.equal((await fetch(`${base}/file?path=${encodeURIComponent('/examples/z.js')}`)).status, 404);
    assert.equal((await fetch(`${base}/file?path=/examples/%2e%2e/%2e%2e/config-secret.txt`)).status, 400);
    assert.equal((await fetch(`${base}/file?path=${encodeURIComponent('/examples/../../config-secret.txt')}`)).status, 400);
    const bad = await fetch(`${base}/file`);
    assert.equal(bad.status, 400);
    assert.equal(typeof (await bad.json()).error, 'string');
  });
});
