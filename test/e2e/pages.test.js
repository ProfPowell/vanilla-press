import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { makeGitSite, git, write } from '../app/git-site-fixture.js';

// A stand-in levels build (as a site's build-levels does): a page whose first address segment is a
// friends-only section goes to dist/_l/friends/, everything else to dist/. No Cook, no network.
const BUILD_LEVELS = `
import { readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
rmSync('dist', { recursive: true, force: true });
const friends = JSON.parse(readFileSync('config/sections.json', 'utf8')).filter((s) => s.access === 'friends').map((s) => s.id);
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!p.endsWith('.html')) continue;
    const rel = p.slice('src/'.length);
    const out = join(friends.includes(rel.split('/')[0]) ? 'dist/_l/friends' : 'dist', rel.endsWith('index.html') ? rel : rel.replace(/\\.html$/, '/index.html'));
    mkdirSync(join(out, '..'), { recursive: true });
    writeFileSync(out, readFileSync(p, 'utf8').replace(/^---\\n[\\s\\S]*?\\n---\\n/, ''));
  }
}
walk('src');
`;

describe('pages end to end (scratch site)', () => {
  let fx, app, base;

  async function api(path, { method = 'GET', body } = {}) {
    const opts = { method };
    if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${app.url}${base}${path}`, opts);
    return { status: res.status, data: await res.json() };
  }
  const createPage = (id, slug, title = slug) => api('/documents', {
    method: 'POST',
    body: { id, meta: { title, slug, collection: 'pages' }, blocks: [{ type: 'paragraph', children: [{ type: 'text', value: `Body of ${title}.` }] }] },
  });
  const publish = (id, body) => api(`/documents/${id}/publish`, { method: 'POST', body });
  const site = (rel) => join(fx.site, rel);
  const assertManifestPaths = (id, json, html) => {
    const entry = JSON.parse(readFileSync(site('.vp/manifest.json'), 'utf8')).documents[id];
    assert.equal(entry?.json, json);
    assert.equal(entry?.html, html);
  };

  before(async () => {
    fx = makeGitSite();
    write(fx.site, 'build.js', BUILD_LEVELS);
    write(fx.site, 'config/sections.json', JSON.stringify([{ id: 'club', access: 'friends' }]));
    write(fx.site, 'src/about/index.html', '<h1>Hand-written about</h1>\n');
    git(fx.site, 'add', '-A');
    git(fx.site, 'commit', '-m', 'levels build, section, hand-written about');
    git(fx.site, 'push');
    app = await startApp({
      port: 0,
      env: { VP_CONFIG_DIR: join(fx.root, 'vp-config') },
      previews: { start() {}, stop: async () => {}, stopAll: async () => {} },
    });
    const added = await fetch(`${app.url}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: fx.site }),
    });
    assert.equal(added.status, 201);
    base = `/api/sites/${(await added.json()).id}`;
  }, { timeout: 60_000 });

  after(async () => {
    await app?.close();
    if (fx) rmSync(fx.root, { recursive: true, force: true });
  });

  it('creates pages at the home, a plain and a nested address', async () => {
    assert.equal((await createPage('doc_home0001', 'index', 'Home page')).status, 201);
    assert.equal((await createPage('doc_about001', 'about', 'About')).status, 201);
    assert.equal((await createPage('doc_setup001', 'node-tutorial/01-setup', 'Setup')).status, 201);
    for (const f of ['index', 'about', 'node-tutorial--01-setup']) {
      assert.ok(existsSync(site(`content/pages/${f}.json`)), f);
    }
  });

  it('publishing over a hand-written page asks first and writes nothing', async () => {
    const jsonBefore = readFileSync(site('content/pages/about.json'), 'utf8');
    const asked = await publish('doc_about001');
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.deepEqual(asked.data, {
      code: 'take-over', url: '/about/',
      error: "There's already a page at /about/ that Vanilla Press didn't make. Replace it with this one?",
    });
    assert.equal(readFileSync(site('src/about/index.html'), 'utf8'), '<h1>Hand-written about</h1>\n');
    assert.equal(readFileSync(site('content/pages/about.json'), 'utf8'), jsonBefore);
    assert.equal((await api('/documents/doc_about001')).data.meta.status, 'draft');
  });

  it('with takeOver the page is published; file, JSON and manifest agree', async () => {
    const res = await publish('doc_about001', { takeOver: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.url, 'https://example.com/about/');
    assert.match(readFileSync(site('src/about/index.html'), 'utf8'), /vp_id: "doc_about001"/);
    assert.ok(existsSync(site('content/pages/about.json')));
    assert.match(readFileSync(site('dist/about/index.html'), 'utf8'), /Body of About\./);
    assertManifestPaths('doc_about001', 'content/pages/about.json', 'src/about/index.html');
    assert.match(git(fx.remote, 'show', 'main:src/about/index.html'), /vp_id: "doc_about001"/);
  });

  it('the home page publishes to src/index.html (the fixture\'s hand-written home is taken over)', async () => {
    const asked = await publish('doc_home0001');
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.equal(asked.data.url, '/');
    assert.equal(readFileSync(site('src/index.html'), 'utf8'), '<h1>Home</h1>\n');
    const res = await publish('doc_home0001', { takeOver: true });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.url, 'https://example.com/');
    assert.match(readFileSync(site('src/index.html'), 'utf8'), /vp_id: "doc_home0001"/);
    assert.ok(existsSync(site('content/pages/index.json')));
    assert.ok(!existsSync(site('src/index/index.html')));
    assertManifestPaths('doc_home0001', 'content/pages/index.json', 'src/index.html');
  });

  it('a nested page publishes to src/<address>/index.html', async () => {
    const res = await publish('doc_setup001');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.url, 'https://example.com/node-tutorial/01-setup/');
    assert.match(readFileSync(site('src/node-tutorial/01-setup/index.html'), 'utf8'), /vp_id: "doc_setup001"/);
    assert.ok(existsSync(site('content/pages/node-tutorial--01-setup.json')));
    assert.ok(existsSync(site('dist/node-tutorial/01-setup/index.html')));
    assertManifestPaths('doc_setup001', 'content/pages/node-tutorial--01-setup.json', 'src/node-tutorial/01-setup/index.html');
  });

  it('a page under a friends-only section lands in the friends tree, not the public one', async () => {
    assert.equal((await createPage('doc_club0001', 'club/welcome', 'Welcome')).status, 201);
    const res = await publish('doc_club0001');
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.restricted, true);
    assert.equal(res.data.access, 'friends');
    // The stand-in build decides the tree; Vanilla Press itself is asserted via restricted/access above.
    assert.ok(existsSync(site('src/club/welcome/index.html')));
    assert.ok(existsSync(site('dist/_l/friends/club/welcome/index.html')));
    assert.ok(!existsSync(site('dist/club/welcome/index.html')), 'not in the public tree');
  });

  it('an address under a reserved folder is refused with 400', async () => {
    const res = await createPage('doc_bad00001', 'posts/sneaky');
    assert.equal(res.status, 400, JSON.stringify(res.data));
    assert.match(res.data.error, /choose another address/);
    assert.ok(!existsSync(site('content/pages/posts--sneaky.json')));
  });
});
