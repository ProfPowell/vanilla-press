import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { exampleRoots, skippedFiles, listExamples, readExample, addressToFile, ExampleError } from '../../src/app/examples.js';

let site;
const put = (rel, text = 'x') => {
  mkdirSync(dirname(join(site, rel)), { recursive: true });
  writeFileSync(join(site, rel), text);
};
const status = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ExampleError); return e.status; } return null; };

beforeEach(() => { site = mkdtempSync(join(tmpdir(), 'vp-examples-')); });
afterEach(() => rmSync(site, { recursive: true, force: true }));

describe('exampleRoots', () => {
  it('defaults to src/examples at /examples/ when that folder exists', () => {
    put('src/examples/a.txt');
    const r = exampleRoots(site);
    assert.equal(r.length, 1);
    assert.equal(r[0].dir, 'src/examples');
    assert.equal(r[0].at, '/examples/');
    assert.ok(r[0].abs.endsWith('src/examples'));
  });
  it('drops roots whose folder does not exist', () => {
    assert.deepEqual(exampleRoots(site), []);
  });
  it('reads config/vp.json', () => {
    put('legacy/a.txt');
    put('config/vp.json', JSON.stringify({ examples: [{ dir: 'legacy', at: '/' }, { dir: 'nope', at: '/n/' }] }));
    const r = exampleRoots(site);
    assert.deepEqual(r.map((x) => [x.dir, x.at]), [['legacy', '/']]);
  });
});

describe('addressToFile', () => {
  it('maps addresses to files', () => {
    put('legacy/php/hello.php');
    put('src/examples/a.txt');
    put('config/vp.json', JSON.stringify({ examples: [{ dir: 'legacy', at: '/' }, { dir: 'src/examples', at: '/examples/' }] }));
    assert.equal(addressToFile(site, '/php/hello.php'), realpathSync(join(site, 'legacy/php/hello.php')));
    assert.equal(addressToFile(site, '/examples/a.txt'), realpathSync(join(site, 'src/examples/a.txt')));
    assert.equal(addressToFile(site, '/missing.txt'), null);
  });
});

describe('skippedFiles', () => {
  it('is empty without the site tree', () => {
    put('content/pages/a.json', '{}');
    assert.equal(skippedFiles(site).size, 0);
  });
  it('lists the old .html of converted pages and reviews only', () => {
    put('config/site-tree.js', `
      topic('a', 'A', 'a-overview.html', { review: 'a-review.html', slides: 'a-slides.html' }),
      topic('b', 'B', 'b-overview.html'),
      folder('dataviz', 'DataViz', 'dataviz'),
    `);
    put('content/pages/a-overview.json', '{}');
    put('content/pages/a-review.json', '{}');
    put('content/pages/dataviz.json', '{}');
    put('content/pages/a-overview--1-x.json', '{}');
    assert.deepEqual([...skippedFiles(site)].sort(), ['legacy/a-overview.html', 'legacy/a-review.html']);
  });
  it('drops skipped files from the listing and refuses to read them', () => {
    put('config/site-tree.js', `topic('a', 'A', 'a-overview.html')`);
    put('content/pages/a-overview.json', '{}');
    put('config/vp.json', JSON.stringify({ examples: [{ dir: 'legacy', at: '/' }] }));
    put('legacy/a-overview.html', '<p>old</p>');
    put('legacy/keep.html', '<p>keep</p>');
    assert.deepEqual(listExamples(site).files.map((f) => f.address), ['/keep.html']);
    assert.equal(status(() => readExample(site, '/a-overview.html')), 404);
  });
});

describe('listExamples', () => {
  beforeEach(() => put('config/vp.json', JSON.stringify({ examples: [{ dir: 'ex', at: '/ex/' }] })));
  it('lists text files with address, size, mtime', () => {
    put('ex/a/b.js', 'hello');
    const { roots, files, truncated } = listExamples(site);
    assert.deepEqual(roots, [{ dir: 'ex', at: '/ex/' }]);
    assert.equal(truncated, false);
    assert.equal(files.length, 1);
    assert.equal(files[0].address, '/ex/a/b.js');
    assert.equal(files[0].size, 5);
    assert.equal(typeof files[0].mtime, 'string');
  });
  it('skips dot files, node_modules, binaries and big files', () => {
    put('ex/.hidden', 'x');
    put('ex/.git/config', 'x');
    put('ex/node_modules/m.js', 'x');
    put('ex/bin.dat', 'a\0b');
    put('ex/big.txt', 'a'.repeat(1_048_577));
    put('ex/edge.txt', 'a'.repeat(1_048_576));
    put('ex/ok.txt', 'ok');
    assert.deepEqual(listExamples(site).files.map((f) => f.address), ['/ex/edge.txt', '/ex/ok.txt']);
  });
  it('treats a NUL only after 8 KB as text', () => {
    put('ex/late.txt', 'a'.repeat(8192) + '\0');
    assert.equal(listExamples(site).files.length, 1);
  });
  it('caps the list and says so', () => {
    for (let i = 0; i < 5; i++) put(`ex/f${i}.txt`);
    const r = listExamples(site, { cap: 3 });
    assert.equal(r.files.length, 3);
    assert.equal(r.truncated, true);
  });
  it('does not list symlinks that leave the root', () => {
    put('outside.txt', 'secret');
    mkdirSync(join(site, 'ex'), { recursive: true });
    symlinkSync(join(site, 'outside.txt'), join(site, 'ex/link.txt'));
    put('ex/ok.txt');
    assert.deepEqual(listExamples(site).files.map((f) => f.address), ['/ex/ok.txt']);
  });
});

describe('readExample', () => {
  beforeEach(() => put('config/vp.json', JSON.stringify({ examples: [{ dir: 'ex', at: '/ex/' }] })));
  it('reads a file', () => {
    put('ex/a.txt', '<b>&</b>');
    const r = readExample(site, '/ex/a.txt');
    assert.equal(r.address, '/ex/a.txt');
    assert.equal(r.text, '<b>&</b>');
    assert.equal(r.size, 8);
    assert.equal(typeof r.mtime, 'string');
  });
  it('404 for missing', () => {
    put('ex/other.txt');
    assert.equal(status(() => readExample(site, '/ex/nope.txt')), 404);
  });
  it('400 for .. segments, encoded or not', () => {
    put('config/other.txt', 'x');
    assert.equal(status(() => readExample(site, '/ex/../config/vp.json')), 400);
    assert.equal(status(() => readExample(site, '/ex/%2e%2e/config/vp.json')), 400);
    assert.equal(status(() => readExample(site, '/ex/..%2fconfig/vp.json')), 400);
    assert.equal(status(() => readExample(site, '/ex/a\0b')), 400);
  });
  it('400 for an address outside every root', () => {
    put('ex/a.txt');
    assert.equal(status(() => readExample(site, '/other/a.txt')), 400);
    assert.equal(status(() => readExample(site, '')), 400);
  });
  it('400 for a symlink escaping the root', () => {
    put('outside.txt', 'secret');
    mkdirSync(join(site, 'ex'), { recursive: true });
    symlinkSync(join(site, 'outside.txt'), join(site, 'ex/link.txt'));
    symlinkSync(site, join(site, 'ex/dir'));
    assert.equal(status(() => readExample(site, '/ex/link.txt')), 400);
    assert.equal(status(() => readExample(site, '/ex/dir/config/vp.json')), 400);
  });
  it('400 for binary and oversized', () => {
    put('ex/bin', 'a\0b');
    put('ex/big', 'a'.repeat(1_048_577));
    assert.equal(status(() => readExample(site, '/ex/bin')), 400);
    assert.equal(status(() => readExample(site, '/ex/big')), 400);
  });
  it('400 for a directory', () => {
    put('ex/d/a.txt');
    assert.equal(status(() => readExample(site, '/ex/d')), 400);
  });
  it('404 for dot files, dot folders, node_modules and symlinks into them', () => {
    put('ex/.hidden', 'x');
    put('ex/.git/config', 'x');
    put('ex/node_modules/m.js', 'x');
    put('ex/.priv/s.txt', 'x');
    symlinkSync(join(site, 'ex/.priv'), join(site, 'ex/pub'));
    for (const a of ['/ex/.hidden', '/ex/.git/config', '/ex/node_modules/m.js', '/ex/pub/s.txt']) {
      assert.equal(status(() => readExample(site, a)), 404, a);
      assert.equal(addressToFile(site, a), null, a);
    }
  });
  it('404 for a skipped converted page', () => {
    put('config/site-tree.js', "topic('a', 'A', 'a-overview.html')");
    put('content/pages/a-overview.json', '{}');
    put('config/vp.json', JSON.stringify({ examples: [{ dir: 'legacy', at: '/' }] }));
    put('legacy/a-overview.html', 'old');
    assert.equal(status(() => readExample(site, '/a-overview.html')), 404);
    assert.equal(addressToFile(site, '/a-overview.html'), null);
  });
  it('addressToFile refuses a symlink that escapes the root', () => {
    put('outside.txt', 'secret');
    put('ex/ok.txt');
    symlinkSync(join(site, 'outside.txt'), join(site, 'ex/link.txt'));
    assert.equal(addressToFile(site, '/ex/link.txt'), null);
    assert.ok(addressToFile(site, '/ex/ok.txt'));
  });
  it('lists a symlink loop once', () => {
    put('ex/a.txt');
    symlinkSync(join(site, 'ex'), join(site, 'ex/loop'));
    assert.deepEqual(listExamples(site).files.map((f) => f.address), ['/ex/a.txt']);
  });
});
