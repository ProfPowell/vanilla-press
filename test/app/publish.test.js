import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setPublished, readSiteUrl, readSiteInfo, checkLive, BuildError, PublishRejectedError, normalizeText, builtPage } from '../../src/app/publish.js';
import * as realGit from '../../src/git/git.js';
import { ensureInstalled, runBuild } from '../../src/app/site-process.js';
import { startApp } from '../../src/app/server.js';
import { resolveWorkspace, openWorkspaceDb } from '../../src/workspace/workspace.js';
import { getDocument, saveDocument } from '../../src/store/content.js';
import { syncDocument } from '../../src/sync/to-site.js';
import { makeGitSite, fakeClock, git, write, BUILD_OK, BUILD_FAIL } from './git-site-fixture.js';
import { publishedFingerprint } from '../../src/app/published-fingerprint.js';
import { saveCustomTheme, ensureThemeSetting, readSetting, migrateVpTheme } from '../../src/app/site-theme.js';

const repoRoot = join(import.meta.dirname, '..', '..');
const ID = 'doc_hello001';
const hello = (meta = {}) => ({
  id: ID,
  meta: { title: 'Hello', slug: 'hello', collection: 'posts', status: 'draft', created: '2026-11-01T00:00:00.000Z', ...meta },
  blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Hi there.' }] }],
});

let fx, db;
afterEach(() => {
  db?.close();
  db = null;
  if (fx) rmSync(fx.root, { recursive: true, force: true });
  fx = null;
});

/** A git site with the Hello draft synced, committed and pushed. */
function setup(opts) {
  fx = makeGitSite(opts);
  const ws = resolveWorkspace({ site: fx.site, env: {}, repoRoot });
  db = openWorkspaceDb(ws);
  const saved = saveDocument(db, hello());
  syncDocument(ws, saved, { collectionsConfig: {} });
  git(fx.site, 'add', 'content');
  git(fx.site, 'commit', '-m', 'add hello');
  if (fx.remote) git(fx.site, 'push');
  return ws;
}

const deps = () => ({ ensureInstalled, runBuild, ...realGit, collectionsConfig: {} });
const lastRemote = () => git(fx.remote, 'log', '-1', '--format=%s', 'main');
const remoteFiles = () => git(fx.remote, 'ls-tree', '-r', '--name-only', 'main').split('\n');

/** Save new text (and meta) for a stored document and sync it, as an editor save does. */
function edit(ws, id, text, meta = {}) {
  const cur = getDocument(db, id);
  const next = saveDocument(db, {
    ...cur, meta: { ...cur.meta, ...meta }, blocks: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }],
  });
  syncDocument(ws, next, { collectionsConfig: {}, previousDoc: cur });
  return next;
}
const headFiles = () => git(fx.site, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
const remoteShow = (path) => git(fx.remote, 'show', `main:${path}`);
const OTHER = 'doc_other001';

/**
 * A stand-in levels build (as the site's build-levels does): a page's level is the
 * higher of its front matter `access` and its section's (config/sections.json);
 * public pages go to dist/, every page at or below a level to dist/_l/<level>/.
 */
const BUILD_LEVELS = `
import { readdirSync, readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
rmSync('dist', { recursive: true, force: true });
const L = ['public', 'friends', 'private'];
const rank = (v) => (v == null ? 0 : L.includes(v) ? L.indexOf(v) : 2);
const sections = existsSync('config/sections.json') ? JSON.parse(readFileSync('config/sections.json', 'utf8')) : [];
const field = (fm, k) => { const m = new RegExp('^' + k + ': (.*)$', 'm').exec(fm); return m ? JSON.parse(m[1]) : null; };
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!p.endsWith('.html')) continue;
    const text = readFileSync(p, 'utf8');
    const fm = (/^---\\n([\\s\\S]*?)\\n---\\n/.exec(text) || [, ''])[1];
    const sec = sections.find((s) => s.id === field(fm, 'section'));
    const level = Math.max(rank(field(fm, 'access')), sec && 'access' in sec ? rank(sec.access) : 0);
    const body = text.replace(/^---\\n[\\s\\S]*?\\n---\\n/, '');
    const rel = join(p.slice('src/'.length, -'.html'.length), 'index.html');
    const trees = [['dist', 0], ['dist/_l/friends', 1], ['dist/_l/private', 2]];
    for (const [root, at] of trees) {
      if (level > at) continue;
      const out = join(root, rel);
      mkdirSync(join(out, '..'), { recursive: true });
      writeFileSync(out, (root === 'dist' ? '' : '<b>' + root + '</b>') + body);
    }
  }
}
walk('src');
`;

describe('setPublished', () => {
  test('publish writes, builds, commits and pushes', async () => {
    const ws = setup();
    const res = await setPublished({ site: { id: 's' }, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(res.url, 'https://example.com/posts/hello/');
    assert.equal(res.sha, git(fx.site, 'rev-parse', 'HEAD'));
    assert.equal(lastRemote(), 'Publish: Hello');
    assert.ok(git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n').includes('src/posts/hello.html'));
    const stored = getDocument(db, ID);
    assert.equal(stored.meta.status, 'published');
    assert.ok(stored.meta.published);
    assert.ok(existsSync(join(fx.site, 'dist', 'posts', 'hello', 'index.html')));
  });

  test('a first publish sets published once; republish keeps it', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    const first = getDocument(db, ID).meta.published;
    await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: deps() });
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(getDocument(db, ID).meta.published, first);
  });

  test('build failure reverts to draft and pushes nothing', async () => {
    const ws = setup();
    write(fx.site, 'build.js', BUILD_FAIL);
    const before = git(fx.remote, 'rev-parse', 'main');
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() }),
      (err) => err instanceof BuildError && /boom: layout post not found/.test(err.log),
    );
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    assert.equal(getDocument(db, ID).meta.published, undefined);
    assert.equal(existsSync(join(fx.site, 'src', 'posts', 'hello.html')), false);
    assert.equal(JSON.parse(readFileSync(join(fx.site, 'content', 'posts', 'hello.json'), 'utf8')).meta.status, 'draft');
    assert.equal(git(fx.remote, 'rev-parse', 'main'), before);
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
  });

  test('publish refuses a post using a component that is off', async () => {
    const ws = setup();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, blocks: [...cur.blocks, { type: 'paragraph', children: [
      { type: 'component', tag: 'x-one', attrs: {}, children: [] },
    ] }] });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    const updatedBefore = getDocument(db, ID).meta.updated;
    let built = 0;
    const d = { ...deps(), runBuild: async () => { built++; return { ok: true, log: '' } }, components: () => new Map() };
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }),
      (err) => err instanceof PublishRejectedError && err.status === 422 &&
        err.message === 'This post uses <x-one>, which is not on for this site. Turn it on under Components, or remove it from the post.',
    );
    assert.equal(built, 0);
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    assert.equal(getDocument(db, ID).meta.updated, updatedBefore);
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    // With the component on, it publishes; unpublish is never refused.
    const on = new Map([['x-one', { tag: 'x-one' }]]);
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: { ...d, components: () => on } });
    assert.equal(res.kind, 'publish');
    const off = await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: d });
    assert.equal(off.kind, 'unpublish');
  });

  test('an untitled note publishes; the commit and page use the slug', async () => {
    const ws = setup();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, title: '', slug: 'n-20261219-183005', collection: 'notes' } });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.kind, 'publish');
    assert.equal(getDocument(db, ID).meta.status, 'published');
    assert.equal(lastRemote(), 'Publish: n-20261219-183005');
    assert.ok(remoteFiles().includes('src/notes/n-20261219-183005.html'));
    assert.ok(!remoteShow('src/notes/n-20261219-183005.html').includes('${title}'));
  });

  test('publish and update refuse a post with no title', async () => {
    const ws = setup();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, title: '' } });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    let built = 0;
    const d = { ...deps(), runBuild: async () => { built++; return { ok: true, log: '' } } };
    const refused = (err) => err instanceof PublishRejectedError && err.status === 422 &&
      err.body.error === 'Give the post a title before publishing.';
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }), refused);
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    // A published post whose title was cleared (stored directly): Update is refused too.
    const pub = getDocument(db, ID);
    saveDocument(db, { ...pub, meta: { ...pub.meta, title: '  ', status: 'published', published: new Date().toISOString() } });
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: d }), refused);
    assert.equal(built, 0);
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    // Unpublish is never refused.
    const off = await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: d });
    assert.equal(off.kind, 'unpublish');
  });

  test('publish and update refuse a post using a component that will not load on the live site (R14)', async () => {
    const ws = setup();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, blocks: [...cur.blocks, { type: 'component', tag: 'marquee-wc', attrs: {}, value: 'Hi' }] });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    let built = 0;
    const note = "Won't load on the live site until @profpowell/marquee-wc ships custom-elements.json in its npm package";
    const on = new Map([['marquee-wc', { tag: 'marquee-wc', package: '@profpowell/marquee-wc', loadsOnLiveSite: false, liveSiteNote: note }]]);
    const d = { ...deps(), runBuild: async () => { built++; return { ok: true, log: '' } }, components: () => on };
    const expected = `This post uses <marquee-wc>, which won't load on the live site: ${note}. Remove it from the post to publish now.`;
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }),
      (err) => err instanceof PublishRejectedError && err.status === 422 && err.message === expected,
    );
    assert.equal(built, 0);
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    // An already published post: Update is refused the same way.
    const pub = getDocument(db, ID);
    saveDocument(db, { ...pub, meta: { ...pub.meta, status: 'published', published: new Date().toISOString() } });
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: d }),
      (err) => err instanceof PublishRejectedError && err.status === 422 && err.message === expected,
    );
    assert.equal(built, 0);
  });

  test('publish refuses a post with a missing media file', async () => {
    const ws = setup();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, image: '/media/b.jpg' }, blocks: [...cur.blocks,
      { type: 'figure', attrs: { src: '/media/a.jpg', alt: 'A' } }] });
    mkdirSync(ws.mediaDir, { recursive: true });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    let built = 0;
    const d = { ...deps(), runBuild: async (dir) => { built++; return runBuild(dir); } };
    const refused = (err) => err instanceof PublishRejectedError && err.status === 422 &&
      err.body.error === 'This post uses files missing from src/media: b.jpg, a.jpg. Remove them or add the files, then publish.';
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }), refused);
    assert.equal(built, 0);
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    // One file back: only the other is named.
    writeFileSync(join(ws.mediaDir, 'b.jpg'), 'x');
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }),
      (err) => err.status === 422 && err.body.error === 'This post uses files missing from src/media: a.jpg. Remove them or add the files, then publish.');
    // Both files there: it publishes as before.
    writeFileSync(join(ws.mediaDir, 'a.jpg'), 'x');
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d });
    assert.equal(res.kind, 'publish');
    assert.equal(built, 1);
    // Update is refused the same way once a file goes; unpublish never is.
    rmSync(join(ws.mediaDir, 'a.jpg'));
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: d }),
      (err) => err.status === 422 && /missing from src\/media: a\.jpg\./.test(err.body.error));
    assert.equal(built, 1);
    const off = await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: d });
    assert.equal(off.kind, 'unpublish');
  });

  test('publish warns, and does nothing, for media more restricted than the page until confirmed', async () => {
    const ws = setup();
    mkdirSync(ws.mediaDir, { recursive: true });
    writeFileSync(join(ws.mediaDir, 'a.jpg'), 'x');
    db.prepare("INSERT INTO media (id, filename, mime_type, size, created, access) VALUES ('m1','a.jpg','image/jpeg',1,'2026-01-01','friends')").run();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, blocks: [...cur.blocks, { type: 'figure', attrs: { src: '/media/a.jpg', alt: 'A' } }] });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    let built = 0;
    const d = { ...deps(), runBuild: async (dir) => { built++; return runBuild(dir); } };
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d }),
      (err) => err instanceof PublishRejectedError && err.status === 409
        && JSON.stringify(err.body.accessWarnings) === JSON.stringify([{ filename: 'a.jpg', access: 'friends' }]),
    );
    assert.equal(built, 0);
    assert.equal(getDocument(db, ID).meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    // Confirmed: it publishes.
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, confirmAccessWarnings: true, deps: d });
    assert.equal(res.kind, 'publish');
    assert.equal(built, 1);
    // A page at the media's own level is not warned.
    await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: d });
    const stored = getDocument(db, ID);
    saveDocument(db, { ...stored, meta: { ...stored.meta, access: 'friends' } });
    const again = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d });
    assert.equal(again.kind, 'publish');
  });

  test('a linked (Unsplash) featured image and figure publish as-is: no file is looked for', async () => {
    const ws = setup();
    const U = 'https://images.unsplash.com/photo-1?w=2400&fit=max&q=80&auto=format';
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, image: U }, blocks: [...cur.blocks,
      { type: 'figure', attrs: { src: U, alt: 'A hill', credit: { name: 'Sam', site: 'Unsplash' } } }] });
    let built = 0;
    const d = { ...deps(), runBuild: async (dir) => { built++; return runBuild(dir); } };
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: d });
    assert.equal(res.kind, 'publish');
    assert.equal(built, 1);
    const committed = git(fx.site, 'show', `HEAD:${git(fx.site, 'show', '--name-only', '--format=', 'HEAD').split('\n').find((f) => f.endsWith('.html') && f.startsWith('src/'))}`);
    assert.ok(committed.includes(`image: ${JSON.stringify(U)}`) || committed.includes(`image: ${U}`), committed.slice(0, 400));
    assert.ok(committed.includes(U.replaceAll('&', '&amp;')) || committed.includes(`src="${U}"`));
  });

  test('build failure keeps an edit saved during the build', async () => {
    const ws = setup();
    const edited = [{ type: 'paragraph', children: [{ type: 'text', value: 'Edited during the build.' }] }];
    const failingBuild = async () => {
      const cur = getDocument(db, ID);
      const next = saveDocument(db, { ...cur, meta: { ...cur.meta, updated: '2099-01-01T00:00:00.000Z' }, blocks: edited });
      syncDocument(ws, next, { collectionsConfig: {}, previousDoc: cur });
      return { ok: false, log: 'boom' };
    };
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: { ...deps(), runBuild: failingBuild } }),
      BuildError,
    );
    const stored = getDocument(db, ID);
    assert.deepEqual(stored.blocks, edited);
    assert.equal(stored.meta.status, 'draft');
    assert.equal(stored.meta.published, undefined);
    assert.equal(stored.meta.updated, '2099-01-01T00:00:00.000Z');
    assert.equal(existsSync(join(fx.site, 'src', 'posts', 'hello.html')), false);
    const onDisk = JSON.parse(readFileSync(join(fx.site, 'content', 'posts', 'hello.json'), 'utf8'));
    assert.deepEqual(onDisk.blocks, edited);
    assert.equal(onDisk.meta.status, 'draft');
  });

  test('publish leaves unrelated changes uncommitted', async () => {
    const ws = setup();
    write(fx.site, 'src/programs/p/index.html', '<p>agent</p>');
    write(fx.site, 'config/main.js', 'export default { changed: 1 };\n');
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(git(fx.site, 'diff', '--name-only'), 'config/main.js'); // modified, not staged
    assert.equal(git(fx.site, 'diff', '--cached', '--name-only'), '');
    assert.equal(git(fx.site, 'ls-files', '--others', '--exclude-standard'), 'src/programs/p/index.html');
    assert.ok(!remoteFiles().includes('src/programs/p/index.html'));
  });

  test('publish never commits a hand-written page in the collection dir', async () => {
    const ws = setup();
    write(fx.site, 'src/posts/mine.html', '---\ntitle: "Mine"\n---\n<p>Hand-written</p>\n');
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.ok(remoteFiles().includes('src/posts/hello.html'));
    assert.ok(!remoteFiles().includes('src/posts/mine.html'));
    assert.equal(git(fx.site, 'ls-files', '--others', '--exclude-standard'), 'src/posts/mine.html');
  });

  test('publish commit includes data/social-feeds when the build wrote snapshots', async () => {
    const ws = setup();
    write(fx.site, 'data/social-feeds/bluesky-alice.example.com.json', JSON.stringify({ fetchedAt: '2026-11-16T00:00:00.000Z', items: [] }));
    const res = await setPublished({ site: { id: 's' }, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.ok(remoteFiles().includes('data/social-feeds/bluesky-alice.example.com.json'));
  });

  test('publish commit includes data/notes when the build wrote the notes archive', async () => {
    const ws = setup();
    write(fx.site, 'data/notes/2026.json', JSON.stringify({ notes: [] }, null, 2) + '\n');
    const res = await setPublished({ site: { id: 's' }, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.ok(remoteFiles().includes('data/notes/2026.json'));
  });

  test('publish commits data/notes-media.json when it changed', async () => {
    const ws = setup();
    write(fx.site, 'data/notes-media.json', JSON.stringify({ media: [] }, null, 2) + '\n');
    const res = await setPublished({ site: { id: 's' }, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.ok(remoteFiles().includes('data/notes-media.json'));
  });

  test('publish on a site with no data/social-feeds still commits and pushes', async () => {
    const ws = setup();
    assert.equal(existsSync(join(fx.site, 'data', 'social-feeds')), false);
    const res = await setPublished({ site: { id: 's' }, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(lastRemote(), 'Publish: Hello');
    assert.ok(!remoteFiles().some((f) => f.startsWith('data/social-feeds')));
  });

  test('unpublish removes the page and pushes', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(res.url, null);
    assert.equal(lastRemote(), 'Unpublish: Hello');
    assert.equal(existsSync(join(fx.site, 'src', 'posts', 'hello.html')), false);
    assert.ok(!remoteFiles().includes('src/posts/hello.html'));
    assert.ok(remoteFiles().includes('content/posts/hello.json'));
    assert.equal(getDocument(db, ID).meta.status, 'draft');
  });

  test('update on a published post commits only its own page, as Update, keeping the published date', async () => {
    const ws = setup();
    const otherSaved = saveDocument(db, { ...hello(), id: OTHER, meta: { ...hello().meta, title: 'Other', slug: 'other' } });
    syncDocument(ws, otherSaved, { collectionsConfig: {} });
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    await setPublished({ site: {}, ws, db, docId: OTHER, publish: true, deps: deps() });
    const published = getDocument(db, ID).meta.published;
    edit(ws, ID, 'Version two.');
    edit(ws, OTHER, 'Other, not live yet.'); // saved, never updated
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(res.url, 'https://example.com/posts/hello/');
    assert.equal(lastRemote(), 'Update: Hello');
    const files = git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n');
    assert.ok(files.includes('src/posts/hello.html'), files.join(' '));
    assert.ok(!files.includes('src/posts/other.html'), files.join(' '));
    assert.match(remoteShow('src/posts/hello.html'), /Version two\./);
    assert.match(remoteShow('src/posts/other.html'), /Hi there\./);
    assert.match(git(fx.site, 'status', '--porcelain'), /M src\/posts\/other\.html/);
    assert.equal(getDocument(db, ID).meta.published, published);
    assert.equal(getDocument(db, ID).meta.status, 'published');
    assert.match(res.expectedText, /Version two\./); // the page this build made, for the live check
  });

  test('publish on an already-published post is an Update too', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    edit(ws, ID, 'Version two.');
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(lastRemote(), 'Update: Hello');
  });

  test('update refuses a post that is not published', async () => {
    const ws = setup();
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: deps() }),
      (err) => err.status === 422 && /not published/.test(err.body.error),
    );
    assert.equal(getDocument(db, ID).meta.status, 'draft');
  });

  test('a failed build on update pushes nothing and keeps the post published', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    edit(ws, ID, 'Version two.');
    write(fx.site, 'build.js', BUILD_FAIL);
    const before = git(fx.remote, 'rev-parse', 'main');
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: deps() }), BuildError);
    assert.equal(git(fx.remote, 'rev-parse', 'main'), before);
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    assert.equal(getDocument(db, ID).meta.status, 'published');
  });

  test('rename a published post, then Update: HEAD has the new page and not the old one', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    edit(ws, ID, 'Renamed.', { slug: 'hello-2' });
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, update: true, deps: deps() });
    assert.ok(headFiles().includes('src/posts/hello-2.html'), headFiles().join(' '));
    assert.ok(!headFiles().includes('src/posts/hello.html'), headFiles().join(' '));
    assert.ok(!remoteFiles().includes('src/posts/hello.html'));
    assert.equal(git(fx.site, 'status', '--porcelain'), '');
  });

  test('rename a published post, then Unpublish: neither page is in HEAD (I-1)', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    edit(ws, ID, 'Renamed.', { slug: 'hello-2' });
    await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: deps() });
    assert.equal(lastRemote(), 'Unpublish: Hello');
    const head = headFiles();
    assert.ok(!head.includes('src/posts/hello.html') && !head.includes('src/posts/hello-2.html'), head.join(' '));
    assert.ok(!remoteFiles().some((f) => f.endsWith('.html') && f.includes('hello')), remoteFiles().join(' '));
  });

  test('a git failure listing the pages makes Unpublish fail, commit nothing and keep the post published', async () => {
    const ws = setup();
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    const localBefore = git(fx.site, 'rev-parse', 'HEAD');
    const failing = { ...deps(), changedSinceHead: async () => { throw new realGit.GitError('git diff timed out after 60s'); } };
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: failing }),
      (err) => !err.name.startsWith('Git') && /timed out/.test(err.message),
    );
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), localBefore);
    assert.equal(getDocument(db, ID).meta.status, 'published');
    assert.ok(existsSync(join(fx.site, 'src', 'posts', 'hello.html')));
  });

  test('without a remote the publish is saved and committed locally', async () => {
    const ws = setup({ remote: false });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'saved');
    assert.equal(git(fx.site, 'log', '-1', '--format=%s'), 'Publish: Hello');
  });
});

describe('published fingerprint', () => {
  const pub = (ws, publish = true, d = deps()) => setPublished({ site: {}, ws, db, docId: ID, publish, deps: d });

  test('publish stores published_fingerprint matching the saved doc', async () => {
    const ws = setup();
    await pub(ws);
    const stored = getDocument(db, ID);
    assert.equal(stored.meta.published_fingerprint, publishedFingerprint(stored));
    assert.equal(JSON.parse(readFileSync(join(fx.site, 'content', 'posts', 'hello.json'), 'utf8')).meta.published_fingerprint, stored.meta.published_fingerprint);
  });

  test('update after an edit stores the new fingerprint', async () => {
    const ws = setup();
    await pub(ws);
    const first = getDocument(db, ID).meta.published_fingerprint;
    edit(ws, ID, 'Changed.');
    await pub(ws);
    const stored = getDocument(db, ID);
    assert.notEqual(stored.meta.published_fingerprint, first);
    assert.equal(stored.meta.published_fingerprint, publishedFingerprint(stored));
  });

  test('unpublish removes published_fingerprint', async () => {
    const ws = setup();
    await pub(ws);
    await pub(ws, false);
    assert.equal(getDocument(db, ID).meta.published_fingerprint, undefined);
  });

  test('a failed build check restores the previous fingerprint', async () => {
    const ws = setup();
    await pub(ws);
    const first = getDocument(db, ID).meta.published_fingerprint;
    edit(ws, ID, 'Changed.');
    write(fx.site, 'build.js', BUILD_FAIL);
    await assert.rejects(pub(ws), BuildError);
    assert.equal(getDocument(db, ID).meta.published_fingerprint, first);
  });

  test('a failed first publish leaves no fingerprint', async () => {
    const ws = setup();
    write(fx.site, 'build.js', BUILD_FAIL);
    await assert.rejects(pub(ws), BuildError);
    assert.equal(getDocument(db, ID).meta.published_fingerprint, undefined);
  });

  test('a push failure (status saved) keeps the fingerprint', async () => {
    const ws = setup({ remote: false });
    const res = await pub(ws);
    assert.equal(res.status, 'saved');
    const stored = getDocument(db, ID);
    assert.equal(stored.meta.published_fingerprint, publishedFingerprint(stored));
  });
});

describe('restricted posts (access levels)', () => {
  /** setup() with the levels build and, optionally, sections.json; returns ws. */
  function setupLevels(sections) {
    const ws = setup();
    write(fx.site, 'build.js', BUILD_LEVELS);
    if (sections) write(fx.site, 'config/sections.json', JSON.stringify(sections));
    git(fx.site, 'add', '-A');
    git(fx.site, 'commit', '-m', 'levels build');
    git(fx.site, 'push');
    return ws;
  }
  const setMeta = (meta) => { const cur = getDocument(db, ID); saveDocument(db, { ...cur, meta: { ...cur.meta, ...meta } }); };

  test('builtPage reads a friends post from dist/_l/friends/, a section-private one from dist/_l/private/', () => {
    const ws = setupLevels([{ id: 'vault', access: 'private' }, { id: 'odd', access: 'Friends' }]);
    write(fx.site, 'dist/posts/hello/index.html', '<p>public tree</p>');
    write(fx.site, 'dist/_l/friends/posts/hello/index.html', '<p>friends tree</p>');
    write(fx.site, 'dist/_l/private/posts/hello/index.html', '<p>private tree</p>');
    const d = (meta) => ({ ...hello(meta), id: ID });
    assert.equal(builtPage(ws.siteDir, d({}), {}), '<p>public tree</p>');
    assert.equal(builtPage(ws.siteDir, d({ access: 'friends' }), {}), '<p>friends tree</p>');
    assert.equal(builtPage(ws.siteDir, d({ section: 'vault' }), {}), '<p>private tree</p>');
    assert.equal(builtPage(ws.siteDir, d({ access: 'friends', section: 'vault' }), {}), '<p>private tree</p>');
    assert.equal(builtPage(ws.siteDir, d({ section: 'odd' }), {}), '<p>private tree</p>', 'an unrecognised section level is private');
    assert.equal(builtPage(ws.siteDir, d({ access: 'bogus' }), {}), '<p>private tree</p>');
  });

  test('publishing a friends post reads its page from the friends tree and reports it restricted', async () => {
    const ws = setupLevels();
    setMeta({ access: 'friends' });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(res.restricted, true);
    assert.equal(res.access, 'friends');
    assert.match(res.expectedText, /dist\/_l\/friends/);
    assert.match(res.expectedText, /Hi there\./);
  });

  test('a public post is not restricted (the result is unchanged)', async () => {
    const ws = setupLevels();
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.ok(!('restricted' in res));
    assert.ok(!('access' in res));
    assert.match(res.expectedText, /Hi there\./);
  });

  test('a post in a friends section using friends media is not warned; its own level is the section\'s', async () => {
    const ws = setupLevels([{ id: 'club', access: 'friends' }]);
    mkdirSync(ws.mediaDir, { recursive: true });
    writeFileSync(join(ws.mediaDir, 'a.jpg'), 'x');
    writeFileSync(join(ws.mediaDir, 'b.jpg'), 'x');
    db.prepare("INSERT INTO media (id, filename, mime_type, size, created, access) VALUES ('m1','a.jpg','image/jpeg',1,'2026-01-01','friends')").run();
    db.prepare("INSERT INTO media (id, filename, mime_type, size, created, access) VALUES ('m2','b.jpg','image/jpeg',1,'2026-01-01','private')").run();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, section: 'club' }, blocks: [...cur.blocks, { type: 'figure', attrs: { src: '/media/a.jpg', alt: 'A' } }] });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.kind, 'publish');
    assert.equal(res.access, 'friends');
    // A private file in that friends section is still warned.
    await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: deps() });
    const now = getDocument(db, ID);
    saveDocument(db, { ...now, blocks: [...now.blocks, { type: 'figure', attrs: { src: '/media/b.jpg', alt: 'B' } }] });
    await assert.rejects(
      setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() }),
      (err) => err.status === 409 && JSON.stringify(err.body.accessWarnings) === JSON.stringify([{ filename: 'b.jpg', access: 'private' }]),
    );
  });

  test('an item card whose item is gone does not block publishing: the result carries a warning', async () => {
    const ws = setup({ remote: true });
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, blocks: [...cur.blocks, { type: 'component', tag: 'item-card', attrs: { catalog: 'art', item: 'gone' } }] });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.kind, 'publish');
    assert.deepEqual(res.cardWarnings, [{ catalog: 'art', item: 'gone', reason: 'missing' }]);
  });

  test('a section whose level is not recognised makes the post private: private media is not warned', async () => {
    const ws = setupLevels([{ id: 'odd', access: 'family' }]);
    mkdirSync(ws.mediaDir, { recursive: true });
    writeFileSync(join(ws.mediaDir, 'b.jpg'), 'x');
    db.prepare("INSERT INTO media (id, filename, mime_type, size, created, access) VALUES ('m2','b.jpg','image/jpeg',1,'2026-01-01','private')").run();
    const cur = getDocument(db, ID);
    saveDocument(db, { ...cur, meta: { ...cur.meta, section: 'odd' }, blocks: [...cur.blocks, { type: 'figure', attrs: { src: '/media/b.jpg', alt: 'B' } }] });
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.access, 'private');
    assert.equal(res.restricted, true);
  });
});

describe('setPublished carries the theme (R3, R4)', () => {
  const VB = 'src/assets/vendor/vanilla-breeze';
  const addVb = (dir) => {
    write(dir, `${VB}/vanilla-breeze.css`, '[data-theme~=classic]{}\n');
    write(dir, `${VB}/themes/swiss.css`, '[data-theme~="swiss"]{--x:1}\n');
  };
  const T = { light: { '--color-primary': 'oklch(0.5 0.2 30)' } };
  const remoteHas = (path) => remoteFiles().includes(path);

  test('publish commits theme.json and custom theme files with the post (R3)', async () => {
    const ws = setup();
    addVb(fx.site);
    const theme = saveCustomTheme(ws, { name: 'Retro Mine', base: 'default', tokens: T });
    assert.equal(theme.id, 'retro-mine');
    edit(ws, ID, 'Hi there.', { theme: 'retro-mine' });
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(lastRemote(), 'Publish: Hello');
    const changed = git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n');
    assert.ok(changed.includes('config/theme.json') && changed.includes('src/assets/themes/retro-mine.css'), changed.join(' '));
    assert.equal(JSON.parse(remoteShow('config/theme.json')).files['retro-mine'], '/assets/themes/retro-mine.css');
    assert.ok(!remoteFiles().some((f) => f.startsWith(VB)), 'the VB copy is not VP\'s to commit');
  });

  test('a post with its own theme and no setting creates the default one (R4)', async () => {
    const ws = setup();
    addVb(fx.site);
    edit(ws, ID, 'Hi there.', { theme: 'swiss' });
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    const s = JSON.parse(remoteShow('config/theme.json'));
    assert.equal(s.name, 'default');
    assert.equal(s.mode, 'auto');
    assert.equal(s.files.swiss, '/assets/vendor/vanilla-breeze/themes/swiss.css');
  });

  test('a site that never opted in gets no theme.json', async () => {
    const ws = setup();
    addVb(fx.site);
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(existsSync(join(fx.site, 'config/theme.json')), false);
    assert.equal(remoteHas('config/theme.json'), false);
  });

  test('the setting is refreshed when the build vendors VB (R5)', async () => {
    const ws = setup();
    ensureThemeSetting(ws); // written before the site had a VB copy: no swiss file
    assert.equal(readSetting(ws).files.swiss, undefined);
    write(fx.site, 'build.js', `${BUILD_OK}
mkdirSync('${VB}/themes', { recursive: true });
writeFileSync('${VB}/vanilla-breeze.css', '[data-theme~=classic]{}\\n');
writeFileSync('${VB}/themes/swiss.css', '[data-theme~="swiss"]{--x:1}\\n');
`);
    let builds = 0;
    await setPublished({ site: {}, ws, db, docId: ID, publish: true,
      deps: { ...deps(), runBuild: async (dir) => { builds++; return runBuild(dir); } } });
    assert.equal(builds, 2); // the second build sees the refreshed setting
    assert.equal(JSON.parse(remoteShow('config/theme.json')).files.swiss, '/assets/vendor/vanilla-breeze/themes/swiss.css');
  });

  test('a failed build puts theme.json back as it was', async () => {
    const ws = setup();
    addVb(fx.site);
    edit(ws, ID, 'Hi there.', { theme: 'swiss' });
    write(fx.site, 'build.js', BUILD_FAIL);
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() }), BuildError);
    assert.equal(existsSync(join(fx.site, 'config/theme.json')), false);
  });

  test('the publish that first commits theme.json drops the vp.json theme key', async () => {
    const ws = setup();
    addVb(fx.site);
    write(fx.site, 'config/vp.json', JSON.stringify({ theme: 'swiss', keep: true }, null, 2) + '\n');
    git(fx.site, 'add', 'config/vp.json');
    git(fx.site, 'commit', '-m', 'legacy');
    git(fx.site, 'push');
    assert.equal(migrateVpTheme(ws), true);
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(JSON.parse(remoteShow('config/theme.json')).name, 'swiss');
    assert.deepEqual(JSON.parse(remoteShow('config/vp.json')), { keep: true });
  });

  test('a failed commit puts vp.json back (M2)', async () => {
    const ws = setup();
    const legacy = JSON.stringify({ theme: 'swiss', keep: true }, null, 2) + '\n';
    write(fx.site, 'config/vp.json', legacy);
    git(fx.site, 'add', 'config/vp.json');
    git(fx.site, 'commit', '-m', 'legacy');
    assert.equal(migrateVpTheme(ws), true);
    const failing = async () => { throw new realGit.GitError('git commit failed: disk full', 'disk full'); };
    await assert.rejects(setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: { ...deps(), commitPaths: failing } }), /disk full/);
    assert.equal(readFileSync(join(fx.site, 'config/vp.json'), 'utf8'), legacy);
  });

  test('unpublish commits no theme files', async () => {
    const ws = setup();
    addVb(fx.site);
    await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    saveCustomTheme(ws, { name: 'Later', base: 'default', tokens: T });
    await setPublished({ site: {}, ws, db, docId: ID, publish: false, deps: deps() });
    assert.equal(lastRemote(), 'Unpublish: Hello');
    assert.equal(remoteHas('config/theme.json'), false);
    assert.equal(remoteHas('src/assets/themes/later.css'), false);
  });
});

describe('readSiteUrl and checkLive', () => {
  test('readSiteUrl reads config/data.js, fresh each time', async () => {
    fx = makeGitSite({ remote: false });
    assert.equal(await readSiteUrl(fx.site), 'https://example.com');
    writeFileSync(join(fx.site, 'config', 'data.js'), "export default { siteUrl: 'https://other.example' };\n");
    assert.equal(await readSiteUrl(fx.site), 'https://other.example');
    writeFileSync(join(fx.site, 'config', 'data.js'), 'export default {};\n');
    assert.equal(await readSiteUrl(fx.site), null);
    rmSync(join(fx.site, 'config', 'data.js'));
    assert.equal(await readSiteUrl(fx.site), null);
  });

  test('readSiteUrl reads a config/data.js that exports an async function, as Cook does', async () => {
    fx = makeGitSite({ remote: false });
    const file = join(fx.site, 'config', 'data.js');
    const marker = join(fx.site, 'ran.txt');
    // A literal siteUrl is read without running the function (a site's data may fetch and write files).
    writeFileSync(file, `import { writeFileSync } from 'node:fs';
export default async function data() {
  writeFileSync(${JSON.stringify(marker)}, 'ran');
  return { siteUrl: 'https://fn.example', siteTitle: 'T' };
}
`);
    assert.equal(await readSiteUrl(fx.site), 'https://fn.example');
    assert.equal(existsSync(marker), false, 'the data function was not run');
    // Worked out at build time: the function is called (with no arguments, as Cook calls it).
    writeFileSync(file, "export default async function data(...args) { return { siteUrl: args.length ? 'wrong' : ['https://', 'computed.example'].join('') }; }\n");
    assert.equal(await readSiteUrl(fx.site), 'https://computed.example');
    writeFileSync(file, "export default function data() { return { siteUrl: 'https://sync.example'.slice(0) }; }\n");
    assert.equal(await readSiteUrl(fx.site), 'https://sync.example');
    writeFileSync(file, "export default async function data() { throw new Error('offline'); }\n");
    assert.equal(await readSiteUrl(fx.site), null);
  });

  test('readSiteInfo names the site for its standard.site publication, never running a data function for it', async () => {
    fx = makeGitSite({ remote: false });
    const file = join(fx.site, 'config', 'data.js');
    writeFileSync(file, "export default { siteUrl: 'https://info.example/', siteTitle: 'Info', siteDescription: 'About it' };\n");
    assert.deepEqual(await readSiteInfo(fx.site), { url: 'https://info.example/', name: 'Info', description: 'About it' });
    const marker = join(fx.site, 'ran.txt');
    writeFileSync(file, `import { writeFileSync } from 'node:fs';
export default async function data() {
  writeFileSync(${JSON.stringify(marker)}, 'ran');
  return { siteUrl: 'https://fn.example', siteTitle: 'From the function', siteDescription: \`computed\` };
}
`);
    // The title is a plain string; the description isn't, so it's left out (and the function never runs).
    assert.deepEqual(await readSiteInfo(fx.site), { url: 'https://fn.example', name: 'From the function' });
    assert.equal(existsSync(marker), false, 'the data function was not run');
    // No title: the url's host.
    writeFileSync(file, "export default { siteUrl: 'https://host.example/blog' };\n");
    assert.deepEqual(await readSiteInfo(fx.site), { url: 'https://host.example/blog', name: 'host.example' });
    writeFileSync(file, 'export default {};\n');
    assert.equal(await readSiteInfo(fx.site), null);
  });

  test('checkLive compares page text', async () => {
    const page = '<html><body><h1>Hello</h1>\n  <p>Hi   there.</p></body></html>';
    const fetchWith = (status, body) => async () => new Response(body, { status });
    const expectedText = '<h1>Hello</h1><p>Hi there.</p>';
    assert.equal(await checkLive({ url: 'https://x/', expectedText, fetch: fetchWith(200, page) }), true);
    assert.equal(await checkLive({ url: 'https://x/', expectedText, fetch: fetchWith(200, '<p>Old</p>') }), false);
    assert.equal(await checkLive({ url: 'https://x/', expectedText, fetch: fetchWith(404, page) }), false);
    const throws = async () => { throw new Error('offline'); };
    assert.equal(await checkLive({ url: 'https://x/', expectedText, fetch: throws }), false);
    assert.equal(normalizeText('<p>a</p>\n<p>b</p>'), 'a b');
  });
});

describe('app routes', () => {
  let app, env, siteId, clock;

  async function api(path, { method = 'GET', body } = {}) {
    const opts = { method };
    if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${app.url}${path}`, opts);
    return { status: res.status, data: await res.json() };
  }

  async function open({ fetchImpl, git: gitOps, siteProcess } = {}) {
    setup();
    db.close();
    db = null;
    env = { VP_CONFIG_DIR: join(fx.root, 'vp-config') };
    clock = fakeClock();
    app = await startApp({
      port: 0, env, previews: { start() {}, stop: async () => {}, stopAll: async () => {} },
      ...(gitOps ? { git: gitOps } : {}),
      ...(siteProcess ? { siteProcess } : {}),
      backup: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
      fetch: fetchImpl,
    });
    const added = await api('/api/sites', { method: 'POST', body: { path: fx.site } });
    assert.equal(added.status, 201, JSON.stringify(added.data));
    siteId = added.data.id;
  }

  afterEach(async () => { await app?.close(); app = null; });

  test('publish route returns status and url; status shows the backup state', async () => {
    await open();
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data, { status: 'pushed', url: 'https://example.com/posts/hello/' });
    assert.equal(lastRemote(), 'Publish: Hello');
    const st = await api(`/api/sites/${siteId}/status`);
    assert.equal(st.status, 200);
    assert.equal(st.data.pending, 0);
    assert.equal(st.data.connected, true);
    assert.ok(st.data.lastPushAt);
    const un = await api(`/api/sites/${siteId}/documents/${ID}/unpublish`, { method: 'POST' });
    assert.deepEqual(un.data, { status: 'pushed', url: null });
    assert.equal(lastRemote(), 'Unpublish: Hello');
  });

  test('publish includes pending draft saves and cancels their timer', async () => {
    await open();
    const other = { id: 'doc_other001', meta: { title: 'Other', slug: 'other', collection: 'posts', status: 'draft' }, blocks: [] };
    assert.equal((await api(`/api/sites/${siteId}/documents`, { method: 'POST', body: other })).status, 201);
    assert.equal((await api(`/api/sites/${siteId}/status`)).data.pending, 1);
    assert.equal(clock.pending(), 1);
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(clock.pending(), 0);
    assert.ok(git(fx.remote, 'show', '--name-only', '--format=', 'main').split('\n').includes('content/posts/other.json'));
    assert.equal((await api(`/api/sites/${siteId}/status`)).data.pending, 0);
  });

  test('saves through the API are backed up after the pause', async () => {
    await open();
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { title: 'Hello 2' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    await clock.advance(30_000);
    assert.equal(lastRemote(), 'Draft: Hello 2 [CI Skip]');
  });

  test('sync-all is noted once as all posts', async () => {
    await open();
    const res = await api(`/api/sites/${siteId}/sync`, { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal((await api(`/api/sites/${siteId}/status`)).data.pending, 1);
    write(fx.site, 'content/posts/hello.json', readFileSync(join(fx.site, 'content/posts/hello.json'), 'utf8')); // unchanged
    write(fx.site, 'config/vp.json', '{"theme":"x"}\n');
    const flushed = await api(`/api/sites/${siteId}/backup`, { method: 'POST' });
    assert.equal(flushed.status, 200);
    assert.equal(flushed.data.pending, 0);
    assert.equal(lastRemote(), 'Edit: all posts [CI Skip]'); // not known to be drafts only
  });

  test('a slug rename of a published post backs up the JSON only; Update moves the page', async () => {
    await open();
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { slug: 'hello-2' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal((await api(`/api/sites/${siteId}/backup`, { method: 'POST' })).data.error, null);
    assert.equal(lastRemote(), 'Edit: Hello [CI Skip]');
    let head = headFiles();
    assert.ok(head.includes('content/posts/hello-2.json') && !head.includes('content/posts/hello.json'), head.join(' '));
    assert.ok(head.includes('src/posts/hello.html') && !head.includes('src/posts/hello-2.html'), head.join(' ')); // live page unchanged
    const up = await api(`/api/sites/${siteId}/documents/${ID}/update`, { method: 'POST' });
    assert.deepEqual(up.data, { status: 'pushed', url: 'https://example.com/posts/hello-2/' });
    assert.equal(lastRemote(), 'Update: Hello');
    assert.deepEqual(remoteFiles().filter((f) => f.includes('hello')).sort(), ['content/posts/hello-2.json', 'src/posts/hello-2.html']);
    assert.equal(git(fx.site, 'diff', '--cached', '--name-only'), '');
  });

  test('rename, restart the app, then Unpublish: neither page is in HEAD', async () => {
    await open();
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { slug: 'hello-2' } } });
    await app.close(); // quits inside the backup pause: nothing flushed
    app = await startApp({
      port: 0, env, previews: { start() {}, stop: async () => {}, stopAll: async () => {} },
      backup: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    });
    const un = await api(`/api/sites/${siteId}/documents/${ID}/unpublish`, { method: 'POST' });
    assert.equal(un.status, 200, JSON.stringify(un.data));
    const head = headFiles();
    assert.ok(!head.includes('src/posts/hello.html') && !head.includes('src/posts/hello-2.html'), head.join(' '));
    assert.ok(head.includes('content/posts/hello-2.json') && !head.includes('content/posts/hello.json'), head.join(' '));
  });

  test('a save during a publish waits until the publish commit; the commit holds the pre-save page', async () => {
    let entered, release;
    const inBuild = new Promise((r) => { entered = r; });
    const gate = new Promise((r) => { release = r; });
    const slowBuild = async (dir) => { entered(); await gate; return runBuild(dir); };
    await open({ siteProcess: { runBuild: slowBuild } });
    const order = [];
    const publishing = api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' }).then((r) => { order.push('publish'); return r; });
    await inBuild;
    const saving = api(`/api/sites/${siteId}/documents/${ID}`, {
      method: 'PUT', body: { blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Saved mid-build.' }] }] },
    }).then((r) => { order.push('save'); return r; });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(order, []); // the save waits for the publish
    release();
    const [pub, put] = await Promise.all([publishing, saving]);
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.deepEqual(order, ['publish', 'save']);
    const committed = git(fx.site, 'show', 'HEAD:src/posts/hello.html');
    assert.match(committed, /Hi there\./);
    assert.doesNotMatch(committed, /Saved mid-build/);
  });

  test('a held page edit does not stop the fast-forward pull on open', async () => {
    await open();
    write(fx.site, 'src/posts/hello.html', '---\nvp_id: "doc_hello001"\n---\n<p>Live</p>\n');
    git(fx.site, 'add', '-A');
    git(fx.site, 'commit', '-m', 'Publish: Hello');
    git(fx.site, 'push');
    write(fx.site, 'src/posts/hello.html', '---\nvp_id: "doc_hello001"\n---\n<p>Held edit</p>\n');
    const remoteId = pushRemotePost();
    assert.ok((await docIds()).includes(remoteId));
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), git(fx.remote, 'rev-parse', 'main'));
    assert.match(readFileSync(join(fx.site, 'src/posts/hello.html'), 'utf8'), /Held edit/);
  });

  test('notLive: true after a saved edit to a published post, false after Update', async () => {
    await open();
    const state = async () => (await api(`/api/sites/${siteId}/documents/${ID}/state`)).data;
    assert.deepEqual(await state(), { notLive: false }); // a draft
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.deepEqual(await state(), { notLive: false });
    await api(`/api/sites/${siteId}/documents/${ID}`, {
      method: 'PUT', body: { blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Version two.' }] }] },
    });
    assert.deepEqual(await state(), { notLive: true });
    await api(`/api/sites/${siteId}/backup`, { method: 'POST' });
    assert.deepEqual(await state(), { notLive: true }); // a backup never makes it live
    await api(`/api/sites/${siteId}/documents/${ID}/update`, { method: 'POST' });
    assert.deepEqual(await state(), { notLive: false });
    assert.equal((await api(`/api/sites/${siteId}/documents/doc_nope0000/state`)).status, 404);
  });

  test('app PUT ignores status and published: only Publish/Update/Unpublish change them', async () => {
    await open();
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    const published = (await api(`/api/sites/${siteId}/documents/${ID}`)).data.meta.published;
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { status: 'draft', published: null, title: 'X' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const doc = (await api(`/api/sites/${siteId}/documents/${ID}`)).data;
    assert.equal(doc.meta.status, 'published');
    assert.equal(doc.meta.published, published);
    assert.equal(doc.meta.title, 'X');
    assert.ok(existsSync(join(fx.site, 'src', 'posts', 'hello.html')));
  });

  test('app POST create stores a new post as a draft whatever status it asks for', async () => {
    await open();
    const body = { id: 'doc_new00001', meta: { title: 'New', slug: 'new', collection: 'posts', status: 'published', published: '2026-01-01T00:00:00.000Z' }, blocks: [] };
    const res = await api(`/api/sites/${siteId}/documents`, { method: 'POST', body });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.meta.status, 'draft');
    assert.equal(res.data.meta.published, undefined);
    assert.equal(existsSync(join(fx.site, 'src', 'posts', 'new.html')), false);
  });

  /** Run `action` with a build held at a gate; while it waits, PUT the full stored meta (as the editor's autosave does). */
  async function raceFullMetaSave(action, { before } = {}) {
    let slow = false, entered, release;
    const inBuild = new Promise((r) => { entered = r; });
    const gate = new Promise((r) => { release = r; });
    const build = async (dir) => { if (slow) { entered(); await gate; } return runBuild(dir); };
    await open({ siteProcess: { runBuild: build } });
    if (before) await api(`/api/sites/${siteId}/documents/${ID}/${before}`, { method: 'POST' });
    const staleMeta = (await api(`/api/sites/${siteId}/documents/${ID}`)).data.meta;
    slow = true;
    const acting = api(`/api/sites/${siteId}/documents/${ID}/${action}`, { method: 'POST' });
    await inBuild;
    const saving = api(`/api/sites/${siteId}/documents/${ID}`, {
      method: 'PUT', body: { meta: { ...staleMeta, title: 'Typed meanwhile' }, blocks: hello().blocks },
    });
    release();
    const [act, put] = await Promise.all([acting, saving]);
    assert.equal(act.status, 200, JSON.stringify(act.data));
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal((await api(`/api/sites/${siteId}/backup`, { method: 'POST' })).data.error, null);
    const doc = (await api(`/api/sites/${siteId}/documents/${ID}`)).data;
    assert.equal(doc.meta.title, 'Typed meanwhile');
    return { doc, headJson: JSON.parse(git(fx.site, 'show', 'HEAD:content/posts/hello.json')) };
  }

  test('a full-meta autosave queued behind Publish does not turn the post back into a draft', async () => {
    const { doc, headJson } = await raceFullMetaSave('publish');
    assert.equal(doc.meta.status, 'published');
    assert.ok(existsSync(join(fx.site, 'src', 'posts', 'hello.html')));
    assert.equal(headJson.meta.status, 'published');
    assert.ok(headFiles().includes('src/posts/hello.html'));
  });

  test('a full-meta autosave queued behind Unpublish does not publish the post again', async () => {
    const { doc, headJson } = await raceFullMetaSave('unpublish', { before: 'publish' });
    assert.equal(doc.meta.status, 'draft');
    assert.equal(existsSync(join(fx.site, 'src', 'posts', 'hello.html')), false);
    assert.equal(headJson.meta.status, 'draft');
    assert.ok(!headFiles().includes('src/posts/hello.html'));
  });

  test('publish route on an untitled draft is a 422 with the reason', async () => {
    await open();
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { title: '' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 422, JSON.stringify(res.data));
    assert.deepEqual(res.data, { error: 'Give the post a title before publishing.' });
  });

  test('update route on a draft is a 422', async () => {
    await open();
    const res = await api(`/api/sites/${siteId}/documents/${ID}/update`, { method: 'POST' });
    assert.equal(res.status, 422, JSON.stringify(res.data));
    assert.match(res.data.error, /not published/);
  });

  /** Create a draft page through the API. */
  const createPage = async (slug, id = 'doc_about001') => api(`/api/sites/${siteId}/documents`, {
    method: 'POST', body: { id, meta: { title: 'About', slug, collection: 'pages' }, blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'About me.' }] }] },
  });

  test('publishing a page over a hand-written file asks first (409), then takes it over', async () => {
    await open();
    write(fx.site, 'src/about/index.html', '<h1>Hand-written about</h1>\n');
    git(fx.site, 'add', 'src/about/index.html');
    git(fx.site, 'commit', '-m', 'hand-written about');
    git(fx.site, 'push');
    assert.equal((await createPage('about')).status, 201);
    await api(`/api/sites/${siteId}/backup`, { method: 'POST' });
    const headBefore = git(fx.site, 'rev-parse', 'HEAD');
    const jsonBefore = readFileSync(join(fx.site, 'content/pages/about.json'), 'utf8');

    const asked = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST' });
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.deepEqual(asked.data, {
      code: 'take-over', url: '/about/',
      error: "There's already a page at /about/ that Vanilla Press didn't make. Replace it with this one?",
    });
    // Nothing written: the hand-written page, the JSON, the stored status and HEAD are as they were.
    assert.equal(readFileSync(join(fx.site, 'src/about/index.html'), 'utf8'), '<h1>Hand-written about</h1>\n');
    assert.equal(readFileSync(join(fx.site, 'content/pages/about.json'), 'utf8'), jsonBefore);
    assert.equal((await api(`/api/sites/${siteId}/documents/doc_about001`)).data.meta.status, 'draft');
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), headBefore);

    const bad = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST', body: { takeOver: 'yes' } });
    assert.equal(bad.status, 400, JSON.stringify(bad.data));

    const res = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST', body: { takeOver: true } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.url, 'https://example.com/about/');
    assert.match(readFileSync(join(fx.site, 'src/about/index.html'), 'utf8'), /vp_id: "doc_about001"/);
    assert.match(remoteShow('src/about/index.html'), /vp_id: "doc_about001"/);
  });

  test('a take over whose build fails puts the hand-written page back', async () => {
    await open();
    write(fx.site, 'src/about/index.html', '<h1>Hand-written about</h1>\n');
    assert.equal((await createPage('about')).status, 201);
    write(fx.site, 'build.js', BUILD_FAIL);
    const res = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST', body: { takeOver: true } });
    assert.equal(res.status, 422, JSON.stringify(res.data));
    assert.equal(readFileSync(join(fx.site, 'src/about/index.html'), 'utf8'), '<h1>Hand-written about</h1>\n');
    assert.equal((await api(`/api/sites/${siteId}/documents/doc_about001`)).data.meta.status, 'draft');
  });

  test('saving a page at a reserved or taken address is a 400 with the reason', async () => {
    await open();
    write(fx.site, 'config/vp.json', JSON.stringify({ reservedPaths: ['notes/'] }));
    const reserved = await createPage('notes/today');
    assert.equal(reserved.status, 400, JSON.stringify(reserved.data));
    assert.match(reserved.data.error, /^"\/notes\/" is used by .*: choose another address\.$/);
    const posts = await createPage('posts');
    assert.equal(posts.status, 400, JSON.stringify(posts.data));
    assert.match(posts.data.error, /"\/posts\/"/);
    assert.equal((await createPage('about')).status, 201);
    const taken = await createPage('about', 'doc_about002');
    assert.equal(taken.status, 400, JSON.stringify(taken.data));
    assert.equal(taken.data.error, 'Another page already uses /about/.');
    const moved = await api(`/api/sites/${siteId}/documents/doc_about001`, { method: 'PUT', body: { meta: { slug: 'notes' } } });
    assert.equal(moved.status, 400, JSON.stringify(moved.data));
    assert.equal((await api(`/api/sites/${siteId}/documents/doc_about001`, { method: 'PUT', body: { meta: { title: 'About me' } } })).status, 200);
    assert.ok(!existsSync(join(fx.site, 'content/pages/notes--today.json')));
  });

  test('publishing a page whose address became reserved is a 400', async () => {
    await open();
    assert.equal((await createPage('about')).status, 201);
    write(fx.site, 'config/vp.json', JSON.stringify({ reservedPaths: ['about'] }));
    const res = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST' });
    assert.equal(res.status, 400, JSON.stringify(res.data));
    assert.match(res.data.error, /"\/about\/" is used by/);
    assert.ok(!existsSync(join(fx.site, 'src/about/index.html')));
  });

  test('publishing a page next to a hand-written src/<address>.html asks first (409); take over removes it (I2)', async () => {
    await open();
    write(fx.site, 'src/colophon.html', '<h1>Hand-written colophon</h1>\n');
    git(fx.site, 'add', 'src/colophon.html');
    git(fx.site, 'commit', '-m', 'hand-written colophon');
    git(fx.site, 'push');
    assert.equal((await createPage('colophon')).status, 201);
    const asked = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST' });
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.deepEqual(asked.data, {
      code: 'take-over', url: '/colophon/',
      error: "There's already a page at /colophon/ that Vanilla Press didn't make. Replace it with this one?",
    });
    assert.ok(!existsSync(join(fx.site, 'src/colophon/index.html')));
    assert.equal(readFileSync(join(fx.site, 'src/colophon.html'), 'utf8'), '<h1>Hand-written colophon</h1>\n');

    const res = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST', body: { takeOver: true } });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok(!existsSync(join(fx.site, 'src/colophon.html')));
    assert.match(readFileSync(join(fx.site, 'src/colophon/index.html'), 'utf8'), /vp_id: "doc_about001"/);
    const files = remoteFiles().filter((f) => f.startsWith('src/colophon'));
    assert.deepEqual(files, ['src/colophon/index.html']);
    assert.equal(git(fx.site, 'status', '--porcelain', '--', 'src'), '');
  });

  test('a take over of src/<address>.html whose build fails puts it back (I2)', async () => {
    await open();
    write(fx.site, 'src/colophon.html', '<h1>Hand-written colophon</h1>\n');
    assert.equal((await createPage('colophon')).status, 201);
    write(fx.site, 'build.js', BUILD_FAIL);
    const res = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST', body: { takeOver: true } });
    assert.equal(res.status, 422, JSON.stringify(res.data));
    assert.equal(readFileSync(join(fx.site, 'src/colophon.html'), 'utf8'), '<h1>Hand-written colophon</h1>\n');
    assert.ok(!existsSync(join(fx.site, 'src/colophon/index.html')));
  });

  test('publishing a post over a hand-written file is still refused with a 422 (M5)', async () => {
    await open();
    write(fx.site, 'src/posts/hello.html', '<h1>Hand-written hello</h1>\n');
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 422, JSON.stringify(res.data));
    assert.match(res.data.error, /^Not saved: Refusing to overwrite src\/posts\/hello\.html/);
    const taken = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST', body: { takeOver: true } });
    assert.equal(taken.status, 422, JSON.stringify(taken.data));
    assert.equal(readFileSync(join(fx.site, 'src/posts/hello.html'), 'utf8'), '<h1>Hand-written hello</h1>\n');
  });

  test('unpublishing a page at a nested address removes it from the live site (C1)', async () => {
    await open();
    assert.equal((await createPage('about')).status, 201);
    const pub = await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST' });
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    assert.ok(remoteFiles().includes('src/about/index.html'));
    const un = await api(`/api/sites/${siteId}/documents/doc_about001/unpublish`, { method: 'POST' });
    assert.equal(un.status, 200, JSON.stringify(un.data));
    assert.ok(!remoteFiles().includes('src/about/index.html'), remoteFiles().join(' '));
    assert.equal(git(fx.site, 'status', '--porcelain', '--', 'src'), '');
  });

  test('moving a published page under its old address, then Update: only the new page is live (C1)', async () => {
    await open();
    assert.equal((await createPage('about')).status, 201);
    assert.equal((await api(`/api/sites/${siteId}/documents/doc_about001/publish`, { method: 'POST' })).status, 200);
    const put = await api(`/api/sites/${siteId}/documents/doc_about001`, { method: 'PUT', body: { meta: { slug: 'about/me' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const up = await api(`/api/sites/${siteId}/documents/doc_about001/update`, { method: 'POST' });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    const files = remoteFiles().filter((f) => f.startsWith('src/about'));
    assert.deepEqual(files, ['src/about/me/index.html']);
    assert.equal(git(fx.site, 'status', '--porcelain', '--', 'src'), '');
  });

  test('live check after Update compares with the page that Update built, even if dist changes later', async () => {
    let body = '';
    await open({ fetchImpl: async () => new Response(body, { status: 200 }) });
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, {
      method: 'PUT', body: { blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Version two.' }] }] },
    });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal((await api(`/api/sites/${siteId}/documents/${ID}/update`, { method: 'POST' })).status, 200);
    const built = readFileSync(join(fx.site, 'dist', 'posts', 'hello', 'index.html'), 'utf8');
    assert.match(built, /Version two\./);
    // Preview's dev server rebuilds dist from a later, unpublished edit.
    write(fx.site, 'dist/posts/hello/index.html', '<p>Version three.</p>\n');
    body = '<p>Version three.</p>';
    assert.equal((await api(`/api/sites/${siteId}/documents/${ID}/live`)).data.live, false);
    body = `<html><body>${built}</body></html>`;
    assert.deepEqual((await api(`/api/sites/${siteId}/documents/${ID}/live`)).data, { live: true, url: 'https://example.com/posts/hello/' });
  });

  test('a restricted post: publish says so, and the live check never polls the public URL', async () => {
    const seen = [];
    await open({ fetchImpl: async (url) => { seen.push(url); return new Response('', { status: 404 }); } });
    write(fx.site, 'build.js', BUILD_LEVELS);
    git(fx.site, 'add', '-A');
    git(fx.site, 'commit', '-m', 'levels build');
    git(fx.site, 'push');
    const put = await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { access: 'friends' } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data, { status: 'pushed', url: 'https://example.com/posts/hello/', restricted: true, access: 'friends' });
    const live = await api(`/api/sites/${siteId}/documents/${ID}/live`);
    assert.deepEqual(live.data, { live: false, url: 'https://example.com/posts/hello/', restricted: true, access: 'friends' });
    assert.deepEqual(seen, []);
  });

  test('build failure is a 422 with the log', async () => {
    await open();
    write(fx.site, 'build.js', BUILD_FAIL);
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 422);
    assert.equal(res.data.error, 'Build failed');
    assert.match(res.data.log, /boom/);
  });

  test('conflicting remote change is a 409', async () => {
    await open();
    assert.equal((await api(`/api/sites/${siteId}/documents/${ID}`)).status, 200); // opened before the remote moves
    const other = fx.clone('other');
    const p = join(other, 'content', 'posts', 'hello.json');
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    doc.meta.status = 'archived'; // the same line Publish changes
    writeFileSync(p, JSON.stringify(doc, null, 2) + '\n');
    git(other, 'commit', '-am', 'remote edit');
    git(other, 'push');
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.deepEqual(res.data.files, ['content/posts/hello.json']);
    assert.ok(res.data.error);
  });

  test('other git errors are a 502 and the post stays published', async () => {
    const failing = { ...realGit, push: async () => { throw new realGit.GitError('git push failed: denied', 'denied'); } };
    await open({ git: failing });
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 502);
    assert.match(res.data.error, /denied/);
    const doc = await api(`/api/sites/${siteId}/documents/${ID}`);
    assert.equal(doc.data.meta.status, 'published');
    assert.match((await api(`/api/sites/${siteId}/status`)).data.error, /denied/);
  });

  test('unknown document is a 404', async () => {
    await open();
    const res = await api(`/api/sites/${siteId}/documents/doc_nope0000/publish`, { method: 'POST' });
    assert.equal(res.status, 404);
  });

  test('live check compares the deployed page with the local build', async () => {
    let body = '<p>old</p>';
    const seen = [];
    await open({ fetchImpl: async (url) => { seen.push(url); return new Response(body, { status: 200 }); } });
    const draftLive = await api(`/api/sites/${siteId}/documents/${ID}/live`);
    assert.deepEqual(draftLive.data, { live: false, url: null });
    await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    const before = await api(`/api/sites/${siteId}/documents/${ID}/live`);
    assert.deepEqual(before.data, { live: false, url: 'https://example.com/posts/hello/' });
    body = `<html><body>${readFileSync(join(fx.site, 'dist', 'posts', 'hello', 'index.html'), 'utf8')}</body></html>`;
    const after = await api(`/api/sites/${siteId}/documents/${ID}/live`);
    assert.deepEqual(after.data, { live: true, url: 'https://example.com/posts/hello/' });
    assert.equal(seen.at(-1), 'https://example.com/posts/hello/');
  });

  /** Push a new post from another clone; returns its id. */
  function pushRemotePost(slug = 'remote') {
    const other = fx.clone(`other-${slug}`);
    const id = `doc_${slug}0001`;
    write(other, `content/posts/${slug}.json`, JSON.stringify({ id, meta: { title: 'From elsewhere', slug, collection: 'posts', status: 'draft' }, blocks: [] }, null, 2) + '\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-m', 'other machine');
    git(other, 'push');
    return id;
  }
  const docIds = async () => (await api(`/api/sites/${siteId}/documents`)).data.map((d) => d.id);

  test('opening a site fast-forwards it first, so a post from another machine is there', async () => {
    await open();
    const remoteId = pushRemotePost();
    assert.ok((await docIds()).includes(remoteId));
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), git(fx.remote, 'rev-parse', 'main'));
  });

  test('opening a site with uncommitted changes in VP paths skips the pull', async () => {
    await open();
    const remoteId = pushRemotePost();
    write(fx.site, 'config/vp.json', '{"theme":"local"}\n'); // unsaved local VP work
    const before = git(fx.site, 'rev-parse', 'HEAD');
    assert.ok(!(await docIds()).includes(remoteId));
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), before);
  });

  test('a failing pull on open is logged and the site still opens', async () => {
    const failing = { ...realGit, pullFastForward: async () => { throw new realGit.GitError('git pull failed: offline', 'offline'); } };
    await open({ git: failing });
    assert.ok((await docIds()).includes(ID));
  });

  test('a backup push that rebased re-syncs the store', async () => {
    await open();
    assert.ok((await docIds()).includes(ID)); // site open
    const remoteId = pushRemotePost();
    await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { title: 'Hello 2' } } });
    assert.equal((await api(`/api/sites/${siteId}/backup`, { method: 'POST' })).data.error, null);
    assert.ok((await docIds()).includes(remoteId));
  });

  test('a publish push that rebased re-syncs the store', async () => {
    await open();
    assert.ok((await docIds()).includes(ID));
    const remoteId = pushRemotePost();
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok((await docIds()).includes(remoteId));
  });

  test('a rebase conflict on publish names the next step', async () => {
    await open();
    assert.ok((await docIds()).includes(ID));
    const other = fx.clone('other');
    const p = join(other, 'content', 'posts', 'hello.json');
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    doc.meta.status = 'archived';
    writeFileSync(p, JSON.stringify(doc, null, 2) + '\n');
    git(other, 'commit', '-am', 'remote edit');
    git(other, 'push');
    const res = await api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /resolve the conflict in content\/posts\/hello\.json, then publish again/);
  });

  test('removing a site pushes its pending saves first', async () => {
    await open();
    await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { title: 'Bye' } } });
    const res = await api(`/api/sites/${siteId}`, { method: 'DELETE' });
    assert.deepEqual(res.data, { ok: true });
    assert.equal(lastRemote(), 'Draft: Bye [CI Skip]');
    assert.equal((await api(`/api/sites/${siteId}/documents`)).status, 404);
  });

  test('removing a site during a publish lets the publish finish, then closes', async () => {
    let entered, release;
    const inBuild = new Promise((r) => { entered = r; });
    const gate = new Promise((r) => { release = r; });
    const slowBuild = async (dir) => { entered(); await gate; return runBuild(dir); };
    await open({ siteProcess: { runBuild: slowBuild } });
    const order = [];
    const publishing = api(`/api/sites/${siteId}/documents/${ID}/publish`, { method: 'POST' })
      .then((r) => { order.push('publish'); return r; });
    await inBuild;
    const removing = api(`/api/sites/${siteId}`, { method: 'DELETE' }).then((r) => { order.push('delete'); return r; });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(order, []); // the removal waits for the publish
    release();
    const [pub, del] = await Promise.all([publishing, removing]);
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    assert.equal(pub.data.status, 'pushed');
    assert.deepEqual(del.data, { ok: true });
    assert.deepEqual(order, ['publish', 'delete']);
    assert.equal(lastRemote(), 'Publish: Hello');
  });

  test('shutdown flushes every open site, then stops previews', async () => {
    const order = [];
    setup();
    db.close();
    db = null;
    env = { VP_CONFIG_DIR: join(fx.root, 'vp-config') };
    clock = fakeClock();
    app = await startApp({
      port: 0, env,
      previews: { start() {}, stop: async () => {}, stopAll: async () => { order.push(`stopAll:${lastRemote()}`); } },
      backup: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    });
    siteId = (await api('/api/sites', { method: 'POST', body: { path: fx.site } })).data.id;
    await api(`/api/sites/${siteId}/documents/${ID}`, { method: 'PUT', body: { meta: { title: 'Bye' } } });
    await app.shutdown();
    app = null;
    assert.deepEqual(order, ['stopAll:Draft: Bye [CI Skip]']);
  });

  // --- Media used by the live site (the committed pages in HEAD) ---
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000003000000020806000000730100', 'hex');
  async function uploadPng(name) {
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), name);
    const res = await fetch(`${app.url}/api/sites/${siteId}/media`, { method: 'POST', body: form });
    assert.equal(res.status, 201, await res.clone().text());
    return res.json();
  }
  const mediaItem = async (id) => (await api(`/api/sites/${siteId}/media`)).data.find((m) => m.id === id);

  test('a file the live page still shows is used until Update, even after a save removed it', async () => {
    await open();
    const base = `/api/sites/${siteId}`;
    const item = await uploadPng('garden.png');
    const para = hello().blocks[0];
    const fig = { type: 'figure', attrs: { src: item.src, alt: 'Garden' } };
    assert.equal((await api(`${base}/documents/${ID}`, { method: 'PUT', body: { blocks: [para, fig] } })).status, 200);
    const pub = await api(`${base}/documents/${ID}/publish`, { method: 'POST' });
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    // The writer swaps the image out; it saves, but is not live yet.
    assert.equal((await api(`${base}/documents/${ID}`, { method: 'PUT', body: { blocks: [para] } })).status, 200);
    assert.deepEqual((await mediaItem(item.id)).usedIn, [{ id: ID, title: 'Hello', status: 'published', liveOnly: true }]);
    const del = await api(`${base}/media/${item.id}`, { method: 'DELETE' });
    assert.equal(del.status, 409, JSON.stringify(del.data));
    assert.deepEqual(del.data.posts, [{ id: ID, title: 'Hello' }]);
    assert.ok(existsSync(join(fx.site, 'src', 'media', item.filename)));
    // Update makes the page without it live: now the file is unused and can go.
    assert.equal((await api(`${base}/documents/${ID}/update`, { method: 'POST' })).status, 200);
    assert.deepEqual((await mediaItem(item.id)).usedIn, []);
    assert.equal((await api(`${base}/media/${item.id}`, { method: 'DELETE' })).status, 200);
  });

  test('a committed hand-written page that shows a file blocks its delete', async () => {
    await open();
    const base = `/api/sites/${siteId}`;
    const item = await uploadPng('team.png');
    write(fx.site, 'src/about.html', `<h1>About</h1>\n<img src="${item.src}" alt="The team">\n`);
    assert.deepEqual((await mediaItem(item.id)).usedIn, [], 'not committed: not on the live site');
    git(fx.site, 'add', 'src/about.html');
    git(fx.site, 'commit', '-m', 'about page');
    assert.deepEqual((await mediaItem(item.id)).usedIn, [{ title: 'src/about.html', path: 'src/about.html', status: 'published' }]);
    const del = await api(`${base}/media/${item.id}`, { method: 'DELETE' });
    assert.equal(del.status, 409, JSON.stringify(del.data));
    assert.deepEqual(del.data.posts, [{ title: 'src/about.html', path: 'src/about.html' }]);
    assert.ok(existsSync(join(fx.site, 'src', 'media', item.filename)));
  });
});

describe('setPublished when another computer changed the theme', () => {
  test('the post publishes, GitHub\'s theme is kept and the result says so', async () => {
    const ws = setup();
    write(fx.site, 'config/theme.json', JSON.stringify({ name: 'default', mode: 'auto', files: {} }, null, 2) + '\n');
    git(fx.site, 'add', 'config/theme.json');
    git(fx.site, 'commit', '-m', 'theme');
    git(fx.site, 'push');
    const other = fx.clone('other');
    write(other, 'config/theme.json', JSON.stringify({ name: 'classic', mode: 'auto', files: {} }, null, 2) + '\n');
    git(other, 'commit', '-am', 'Theme: classic');
    git(other, 'push');
    // This computer's theme.json changed too (adjacent line: a textual conflict).
    write(fx.site, 'config/theme.json', JSON.stringify({ name: 'default', mode: 'dark', files: {} }, null, 2) + '\n');
    const res = await setPublished({ site: {}, ws, db, docId: ID, publish: true, deps: deps() });
    assert.equal(res.status, 'pushed');
    assert.equal(res.themeFromElsewhere, true);
    assert.equal(git(fx.site, 'rev-parse', 'HEAD'), git(fx.remote, 'rev-parse', 'main'));
    assert.equal(JSON.parse(remoteShow('config/theme.json')).name, 'classic');
    assert.equal(JSON.parse(readFileSync(join(fx.site, 'config/theme.json'), 'utf8')).name, 'classic');
    assert.ok(remoteFiles().includes('src/posts/hello.html'));
    assert.equal(git(fx.site, 'status', '--porcelain', '--', 'config/theme.json'), '');
  });
});
