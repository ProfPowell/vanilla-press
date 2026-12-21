/**
 * API sync tests: with a site workspace every document change is synced
 * into the Cook site; without one (fixture mode) nothing is written.
 */

import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createRouter, sendJson } from '../../src/server/router.js';
import { mountApi } from '../../src/server/api.js';
import { resolveWorkspace, openWorkspaceDb } from '../../src/workspace/workspace.js';
import { setConfig } from '../../src/store/config.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Start an API server; returns { api, close }. */
async function startApi(db, options) {
  const router = createRouter();
  mountApi(router, db, { rootDir: repoRoot, ...options });
  // Same catch-all as src/server/index.js: an uncaught throw becomes a text/plain 500.
  const server = createServer(async (req, res) => {
    try {
      if (!(await router.handle(req, res))) sendJson(res, 404, { error: 'Not found' });
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
      }
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  async function api(path, { method = 'GET', body, form } = {}) {
    const opts = { method };
    if (form) opts.body = form;
    else if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`http://localhost:${port}${path}`, opts);
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { notJson: text }; }
    return { status: res.status, data };
  }
  return { api, close: () => new Promise((r) => server.close(r)) };
}

const postBody = (meta = {}) => ({
  meta: {
    title: 'Hello',
    slug: 'hello',
    collection: 'posts',
    status: 'published',
    published: '2026-01-02T10:00:00.000Z',
    ...meta,
  },
  blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Hi there.' }] }],
});

describe('API with a site workspace', () => {
  let site, ws, db, api, close, id;
  const JSON_REL = 'content/posts/hello.json';
  const HTML_REL = 'src/posts/hello.html';
  const at = (rel) => join(site, rel);

  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-sync-api-'));
    ws = resolveWorkspace({ site, repoRoot });
    db = openWorkspaceDb(ws);
    ({ api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws }));
  });

  after(async () => {
    await close();
    db.close();
    rmSync(site, { recursive: true, force: true });
  });

  it('GET /api/workspace reports the site with sync enabled', async () => {
    const { status, data } = await api('/api/workspace');
    assert.equal(status, 200);
    assert.deepEqual(data, { site, syncEnabled: true, previewUrl: 'http://localhost:3000' });
  });

  it('GET /api/workspace reports a configured preview_url', async () => {
    setConfig(db, 'preview_url', 'http://localhost:4000');
    const { data } = await api('/api/workspace');
    assert.equal(data.previewUrl, 'http://localhost:4000');
    db.prepare("DELETE FROM config WHERE key = 'preview_url'").run();
  });

  it('POST a published doc syncs JSON and HTML', async () => {
    const { status, data } = await api('/api/documents', { method: 'POST', body: postBody() });
    assert.equal(status, 201);
    id = data.id;
    assert.ok(existsSync(at(JSON_REL)));
    assert.ok(existsSync(at(HTML_REL)));
    assert.equal(JSON.parse(readFileSync(at(JSON_REL), 'utf8')).id, id);
  });

  it('PUT status draft removes the HTML and keeps the JSON', async () => {
    const { status } = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { status: 'draft' } } });
    assert.equal(status, 200);
    assert.ok(!existsSync(at(HTML_REL)));
    assert.ok(existsSync(at(JSON_REL)));
  });

  it('PUT after a hand edit on disk is a 409 and does not save', async () => {
    const onDisk = JSON.parse(readFileSync(at(JSON_REL), 'utf8'));
    onDisk.meta.title = 'Edited on disk';
    writeFileSync(at(JSON_REL), JSON.stringify(onDisk, null, 2) + '\n');

    const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { title: 'Edited in VP' } } });
    assert.equal(put.status, 409);
    assert.equal(put.data.error, 'This document changed on disk (e.g. git pull).');
    assert.equal(put.data.path, JSON_REL);

    const get = await api(`/api/documents/${id}`);
    assert.equal(get.data.meta.title, 'Hello');
    assert.equal(JSON.parse(readFileSync(at(JSON_REL), 'utf8')).meta.title, 'Edited on disk');
  });

  it('POST /api/documents/:id/reload loads the on-disk version, then PUT succeeds', async () => {
    const reload = await api(`/api/documents/${id}/reload`, { method: 'POST' });
    assert.equal(reload.status, 200);
    assert.equal(reload.data.meta.title, 'Edited on disk');

    const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { title: 'After reload' } } });
    assert.equal(put.status, 200);
    assert.equal(JSON.parse(readFileSync(at(JSON_REL), 'utf8')).meta.title, 'After reload');
  });

  it('POST with an existing id is also checked for conflicts', async () => {
    const onDisk = JSON.parse(readFileSync(at(JSON_REL), 'utf8'));
    onDisk.meta.title = 'Edited again';
    writeFileSync(at(JSON_REL), JSON.stringify(onDisk, null, 2) + '\n');

    const post = await api('/api/documents', { method: 'POST', body: { id, ...postBody({ title: 'Clobber' }) } });
    assert.equal(post.status, 409);
    assert.equal(post.data.path, JSON_REL);
    assert.equal((await api(`/api/documents/${id}`)).data.meta.title, 'After reload');
    await api(`/api/documents/${id}/reload`, { method: 'POST' });
  });

  it('POST /api/sync re-syncs every document', async () => {
    await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { status: 'published' } } });
    rmSync(at(HTML_REL));
    const { status, data } = await api('/api/sync', { method: 'POST' });
    assert.equal(status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.synced, 1);
    assert.deepEqual(data.conflicts, []);
    assert.ok(existsSync(at(HTML_REL)));
    assert.ok(existsSync(at('content/media.json')));
    assert.equal(existsSync(at('config/vp.json')), false); // the theme lives in config/theme.json now
  });

  it('DELETE of a published doc is refused (409) and deletes nothing', async () => {
    const published = await api(`/api/documents/${id}`);
    assert.equal(published.data.meta.status, 'published');
    const res = await api(`/api/documents/${id}`, { method: 'DELETE' });
    assert.equal(res.status, 409);
    assert.equal(res.data.error, 'Unpublish this post before deleting it.');
    assert.ok(existsSync(at(JSON_REL)));
    assert.ok(existsSync(at(HTML_REL)));
    const list = await api('/api/documents');
    assert.ok(JSON.stringify(list.data).includes(id));
  });

  it('DELETE removes both files', async () => {
    await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { status: 'draft' } } });
    const { status } = await api(`/api/documents/${id}`, { method: 'DELETE' });
    assert.equal(status, 200);
    assert.ok(!existsSync(at(JSON_REL)));
    assert.ok(!existsSync(at(HTML_REL)));
  });

  it('media.json follows upload, alt edit and delete', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 10, 1, 1, 0x11, 0]);
    const form = new FormData();
    form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'pic.jpg');
    form.append('alt', 'A picture');
    const { status, data } = await api('/api/media', { method: 'POST', form });
    assert.equal(status, 201);
    assert.ok(existsSync(join(site, 'src', 'media', data.filename)));
    const read = () => JSON.parse(readFileSync(at('content/media.json'), 'utf8'));
    assert.equal(read().length, 1);
    assert.equal(read()[0].filename, data.filename);
    assert.equal(read()[0].alt, 'A picture');
    assert.equal(read()[0].original_name, 'pic.jpg');
    assert.equal(read()[0].width, 10);

    await api(`/api/media/${data.id}`, { method: 'PUT', body: { alt: '' } });
    assert.equal(read()[0].alt, '');
    await api(`/api/media/${data.id}`, { method: 'PUT', body: { alt: null } });
    assert.equal(read()[0].alt, null);

    const del = await api(`/api/media/${data.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.deepEqual(read(), []);
    assert.ok(!existsSync(join(site, 'src', 'media', data.filename)));
  });

  it('a media.json write that fails after the upload is logged, not a 500', async () => {
    const target = at('content/media.json');
    rmSync(target);
    mkdirSync(target); // renaming a file onto a directory fails
    const errors = mock.method(console, 'error', () => {});
    try {
      const form = new FormData();
      form.append('file', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 2, 1, 1, 0x11, 0])]), 'ok.jpg');
      const { status, data } = await api('/api/media', { method: 'POST', form });
      assert.equal(status, 201);
      assert.ok(existsSync(join(site, 'src', 'media', data.filename)));
      assert.ok(errors.mock.calls.length >= 1);
      await api(`/api/media/${data.id}`, { method: 'DELETE' });
    } finally {
      errors.mock.restore();
      rmSync(target, { recursive: true, force: true });
    }
  });

  it('PUT /api/config/theme no longer rewrites config/vp.json', async () => {
    mkdirSync(at('config'), { recursive: true });
    writeFileSync(at('config/vp.json'), '{ "other": 1 }\n');
    const { status } = await api('/api/config/theme', { method: 'PUT', body: { value: 'amber' } });
    assert.equal(status, 200);
    assert.equal(readFileSync(at('config/vp.json'), 'utf8'), '{ "other": 1 }\n');
    await api('/api/sync', { method: 'POST' });
    assert.equal(readFileSync(at('config/vp.json'), 'utf8'), '{ "other": 1 }\n');
  });
});

describe('uploads from a document\'s editor default to its level (access levels)', () => {
  let site, ws, db, api, close;
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 20, 0, 10, 1, 1, 0x11, 0]);
  let n = 0;
  const upload = async (fields = {}) => {
    const form = new FormData();
    form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), `up${++n}.jpg`);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const res = await api('/api/media', { method: 'POST', form });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data;
  };

  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-upload-level-'));
    mkdirSync(join(site, 'config'), { recursive: true });
    writeFileSync(join(site, 'config', 'sections.json'), JSON.stringify([
      { id: 'club', label: 'Club', access: 'friends' }, { id: 'odd', access: 'family' }, { id: 'news' },
    ]));
    ws = resolveWorkspace({ site, repoRoot });
    db = openWorkspaceDb(ws);
    ({ api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws }));
  });
  after(async () => {
    await close();
    db.close();
    rmSync(site, { recursive: true, force: true });
  });

  it('an upload from the media library (no document) stays public', async () => {
    assert.equal((await upload()).access, 'public');
  });

  it("the editor's document level and section level: the higher one", async () => {
    assert.equal((await upload({ document_access: 'friends' })).access, 'friends');
    assert.equal((await upload({ document_access: 'private' })).access, 'private');
    assert.equal((await upload({ document_section: 'club' })).access, 'friends');
    assert.equal((await upload({ document_access: 'private', document_section: 'club' })).access, 'private');
    assert.equal((await upload({ document_access: 'public', document_section: 'news' })).access, 'public');
  });

  it('unknown levels fail closed to private', async () => {
    assert.equal((await upload({ document_section: 'odd' })).access, 'private');
    assert.equal((await upload({ document_access: 'Friends' })).access, 'private');
  });

  it('a stored document (by id) gives its own and its section level', async () => {
    const mk = async (meta, slug) => {
      const r = await api('/api/documents', { method: 'POST', body: postBody({ slug, status: 'draft', ...meta }) });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.id;
    };
    const friendsDoc = await mk({ access: 'friends' }, 'fr-doc');
    const clubDoc = await mk({ section: 'club' }, 'club-doc');
    const publicDoc = await mk({}, 'pub-doc');
    assert.equal((await upload({ document: friendsDoc })).access, 'friends');
    assert.equal((await upload({ document: clubDoc })).access, 'friends');
    assert.equal((await upload({ document: publicDoc })).access, 'public');
    // The editor's unsaved level counts too: the higher one wins.
    assert.equal((await upload({ document: friendsDoc, document_access: 'private' })).access, 'private');
  });

  it("an unsaved page takes its address's section level before its first save; posts do not", async () => {
    assert.equal((await upload({ document_collection: 'pages', document_slug: 'club/x' })).access, 'friends');
    assert.equal((await upload({ document_collection: 'pages', document_slug: 'about' })).access, 'public');
    assert.equal((await upload({ document_collection: 'posts', document_slug: 'club' })).access, 'public');
    assert.equal((await upload({ document_collection: 'pages', document_slug: 'club/x', document_access: 'private' })).access, 'private');
  });

  it('a restricted upload is written to media.json with its level', async () => {
    const item = await upload({ document_access: 'friends' });
    const entry = JSON.parse(readFileSync(join(site, 'content', 'media.json'), 'utf8')).find((e) => e.id === item.id);
    assert.equal(entry.access, 'friends');
  });
});

describe('API refuses saves whose sync would be rejected', () => {
  let site, ws, db, api, close, id;
  const at = (rel) => join(site, rel);
  /** Every file under the site (except the store) with its contents. */
  const snapshot = () => {
    const out = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const abs = join(d, e.name);
        if (e.name === '.vp') continue;
        if (e.isDirectory()) walk(abs); else out.push(`${abs}:${readFileSync(abs, 'utf8')}`);
      }
    };
    walk(site);
    return out.sort();
  };

  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-sync-preflight-'));
    ws = resolveWorkspace({ site, repoRoot });
    db = openWorkspaceDb(ws);
    ({ api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws }));
    const { data } = await api('/api/documents', { method: 'POST', body: postBody() });
    id = data.id;
  });

  after(async () => {
    await close();
    db.close();
    rmSync(site, { recursive: true, force: true });
  });

  it('renaming onto a hand-written HTML page is 422 Not saved, with nothing changed', async () => {
    mkdirSync(at('src/posts'), { recursive: true });
    writeFileSync(at('src/posts/foreign.html'), '<p>mine</p>\n');
    const before = snapshot();

    const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { slug: 'foreign' } } });
    assert.equal(put.status, 422);
    assert.match(put.data.error, /^Not saved: /);
    assert.equal(put.data.path, undefined);
    assert.equal((await api(`/api/documents/${id}`)).data.meta.slug, 'hello');
    assert.deepEqual(snapshot(), before);
  });

  it('renaming onto an unowned JSON file is 422 Not saved, with nothing changed', async () => {
    mkdirSync(at('content/posts'), { recursive: true });
    writeFileSync(at('content/posts/unowned.json'), '{"not":"vp"}\n');
    const before = snapshot();

    const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { slug: 'unowned' } } });
    assert.equal(put.status, 422);
    assert.match(put.data.error, /^Not saved: /);
    assert.equal((await api(`/api/documents/${id}`)).data.meta.slug, 'hello');
    assert.deepEqual(snapshot(), before);
  });

  it('creating a new doc onto an unowned JSON file is 422 and saves nothing', async () => {
    const post = await api('/api/documents', { method: 'POST', body: { id: 'doc_newone1', ...postBody({ slug: 'unowned' }) } });
    assert.equal(post.status, 422);
    assert.match(post.data.error, /^Not saved: /);
    assert.equal((await api('/api/documents/doc_newone1')).status, 404);
  });

  it('renaming a published page onto a hand-written file asks to take over (409), then takes it over', async () => {
    const page = { meta: { title: 'About', slug: 'about', collection: 'pages', status: 'published', published: '2026-01-02T10:00:00.000Z' }, blocks: [] };
    const made = await api('/api/documents', { method: 'POST', body: { id: 'doc_pagemove', ...page } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    mkdirSync(at('src/me'), { recursive: true });
    writeFileSync(at('src/me/index.html'), '<p>hand written</p>\n');
    const before = snapshot();

    const asked = await api('/api/documents/doc_pagemove', { method: 'PUT', body: { meta: { slug: 'me' } } });
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.deepEqual(asked.data, {
      code: 'take-over', url: '/me/',
      error: "There's already a page at /me/ that Vanilla Press didn't make. Replace it with this one?",
    });
    assert.deepEqual(snapshot(), before);
    assert.equal((await api('/api/documents/doc_pagemove')).data.meta.slug, 'about');

    const bad = await api('/api/documents/doc_pagemove', { method: 'PUT', body: { meta: { slug: 'me' }, takeOver: 'yes' } });
    assert.equal(bad.status, 400, JSON.stringify(bad.data));

    const put = await api('/api/documents/doc_pagemove', { method: 'PUT', body: { meta: { slug: 'me' }, takeOver: true } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.match(readFileSync(at('src/me/index.html'), 'utf8'), /vp_id: "doc_pagemove"/);
    assert.ok(!existsSync(at('src/about/index.html')));
    assert.ok(!existsSync(at('content/pages/about.json')));
  });

  it('a normal edit afterwards still saves and syncs', async () => {
    const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { title: 'Still fine' } } });
    assert.equal(put.status, 200);
    assert.equal(JSON.parse(readFileSync(at('content/posts/hello.json'), 'utf8')).meta.title, 'Still fine');
  });
});

describe('API errors are JSON (final fix)', () => {
  let site, ws, db, api, close, id;
  const at = (rel) => join(site, rel);

  before(async () => {
    site = mkdtempSync(join(tmpdir(), 'vp-sync-errors-'));
    ws = resolveWorkspace({ site, repoRoot });
    db = openWorkspaceDb(ws);
    ({ api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws }));
    id = (await api('/api/documents', { method: 'POST', body: postBody() })).data.id;
  });

  after(async () => {
    await close();
    db.close();
    rmSync(site, { recursive: true, force: true });
  });

  it('a reserved collection name is 422 Not saved', async () => {
    const post = await api('/api/documents', { method: 'POST', body: postBody({ collection: 'layouts', slug: 'x' }) });
    assert.equal(post.status, 422);
    assert.match(post.data.error, /^Not saved: Reserved collection name: layouts/);
  });

  it('a corrupt local manifest makes PUT a JSON 500 naming the manifest, and saves nothing', async () => {
    // A published post can't be deleted at all; make it a draft so the delete reaches the manifest.
    assert.equal((await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { status: 'draft' } } })).status, 200);
    const good = readFileSync(at('.vp/manifest.json'), 'utf8');
    writeFileSync(at('.vp/manifest.json'), '{not json');
    mock.method(console, 'error', () => {});
    try {
      const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { title: 'Lost' } } });
      assert.equal(put.status, 500);
      assert.match(put.data.error, /\.vp\/manifest\.json/);
      assert.equal((await api(`/api/documents/${id}`)).data.meta.title, 'Hello');
      assert.equal(JSON.parse(readFileSync(at('content/posts/hello.json'), 'utf8')).meta.title, 'Hello');

      const post = await api('/api/documents', { method: 'POST', body: postBody({ slug: 'other' }) });
      assert.equal(post.status, 500);
      assert.match(post.data.error, /manifest/);

      const del = await api(`/api/documents/${id}`, { method: 'DELETE' });
      assert.equal(del.status, 500);
      assert.match(del.data.error, /manifest/);
      assert.equal((await api(`/api/documents/${id}`)).status, 200);

      const reload = await api(`/api/documents/${id}/reload`, { method: 'POST' });
      assert.ok(reload.status >= 400 && typeof reload.data.error === 'string');
    } finally {
      mock.restoreAll();
      writeFileSync(at('.vp/manifest.json'), good);
    }
  });
});

describe('API in fixture mode', () => {
  let db, api, close, mediaDir;

  before(async () => {
    mediaDir = mkdtempSync(join(tmpdir(), 'vp-fixture-media-'));
    db = new Database(':memory:');
    migrate(db);
    ({ api, close } = await startApi(db, { mediaDir }));
  });

  after(async () => {
    await close();
    db.close();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  it('GET /api/workspace reports sync disabled', async () => {
    const { data } = await api('/api/workspace');
    assert.deepEqual(data, { site: null, syncEnabled: false, previewUrl: 'http://localhost:3000' });
  });

  it('POST writes no synced files into the repo', async () => {
    const slug = 'fixture-mode-no-sync';
    const { status } = await api('/api/documents', { method: 'POST', body: postBody({ slug }) });
    assert.equal(status, 201);
    assert.ok(!existsSync(join(repoRoot, 'content', 'posts', `${slug}.json`)));
    assert.ok(!existsSync(join(repoRoot, 'src', 'posts', `${slug}.html`)));
    assert.ok(!existsSync(join(repoRoot, 'content', '.vp-manifest.json')));
    assert.ok(!existsSync(join(repoRoot, '.vp', 'manifest.json')));
  });

  it('POST /api/sync syncs nothing', async () => {
    const { status, data } = await api('/api/sync', { method: 'POST' });
    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true, synced: 0 });
  });
});

describe('GET /api/layouts', () => {
  it('without a workspace is unsupported with no message', async () => {
    const db = new Database(':memory:');
    migrate(db);
    const { api, close } = await startApi(db, {});
    try {
      const { status, data } = await api('/api/layouts');
      assert.equal(status, 200);
      assert.deepEqual(data, { supported: false, message: null, layouts: [] });
    } finally {
      await close();
      db.close();
    }
  });

  it('with a workspace lists the site layouts (fallback scan)', async () => {
    const site = mkdtempSync(join(tmpdir(), 'vp-layouts-api-'));
    mkdirSync(join(site, 'src', 'layouts'), { recursive: true });
    writeFileSync(join(site, 'src/layouts/post.html'), '<html><body>${content}</body></html>');
    const ws = resolveWorkspace({ site, repoRoot });
    const db = openWorkspaceDb(ws);
    const { api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws });
    try {
      const { status, data } = await api('/api/layouts');
      assert.equal(status, 200);
      assert.equal(data.supported, false);
      assert.match(data.message, /too old/);
      assert.deepEqual(data.layouts.map((l) => l.name), ['post']);
    } finally {
      await close();
      db.close();
      rmSync(site, { recursive: true, force: true });
    }
  });
});

describe('GET /api/sections', () => {
  it('without a workspace is an empty list', async () => {
    const db = new Database(':memory:');
    migrate(db);
    const { api, close } = await startApi(db, {});
    try {
      const { status, data } = await api('/api/sections');
      assert.equal(status, 200);
      assert.deepEqual(data, { sections: [] });
    } finally {
      await close();
      db.close();
    }
  });

  it("with a workspace lists the site's sections and their levels", async () => {
    const site = mkdtempSync(join(tmpdir(), 'vp-sections-api-'));
    mkdirSync(join(site, 'config'), { recursive: true });
    writeFileSync(join(site, 'config/sections.json'), JSON.stringify([{ id: 'art', label: 'Art', access: 'friends' }, { id: 'news' }]));
    const ws = resolveWorkspace({ site, repoRoot });
    const db = openWorkspaceDb(ws);
    const { api, close } = await startApi(db, { mediaDir: ws.mediaDir, workspace: ws });
    try {
      const { data } = await api('/api/sections');
      assert.deepEqual(data, { sections: [{ id: 'art', label: 'Art', access: 'friends' }, { id: 'news', label: 'news', access: null }] });
    } finally {
      await close();
      db.close();
      rmSync(site, { recursive: true, force: true });
    }
  });
});
