/**
 * API integration tests for Vanilla Press dev server.
 *
 * Uses in-memory SQLite and a real HTTP server to test the full API stack.
 */

import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createRouter, sendJson } from '../../src/server/router.js';
import { mountApi } from '../../src/server/api.js';
import { createCatalog, createItem } from '../../src/store/catalogs.js';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TMP_DIR = join(__dirname, '..', '..', '_test_tmp');
const MEDIA_DIR = join(TMP_DIR, 'media');

let db, server, port;

/**
 * Make an API request to the test server.
 */
async function api(path, options = {}) {
  const { method = 'GET', body, query, form } = options;

  let url = `http://localhost:${port}${path}`;
  if (query) {
    const params = new URLSearchParams(query);
    url += `?${params}`;
  }

  const fetchOptions = { method };
  if (form) {
    fetchOptions.body = form;
  } else if (body !== undefined) {
    fetchOptions.headers = { 'Content-Type': 'application/json' };
    fetchOptions.body = JSON.stringify(body);
  }

  const res = await fetch(url, fetchOptions);
  const data = await res.json();
  return { status: res.status, data };
}

describe('API', () => {
  before(async () => {
    // Setup
    if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true });
    mkdirSync(MEDIA_DIR, { recursive: true });

    db = new Database(':memory:');
    migrate(db);

    const router = createRouter();
    mountApi(router, db, {
      rootDir: join(__dirname, '..', '..'),
      mediaDir: MEDIA_DIR,
    });

    server = createServer(async (req, res) => {
      const handled = await router.handle(req, res);
      if (!handled) {
        sendJson(res, 404, { error: 'Not found' });
      }
    });

    await new Promise((resolve) => {
      server.listen(0, () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  after(() => {
    server.close();
    db.close();
    if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true });
  });

  describe('CRUD lifecycle', () => {
    let docId;

    it('creates a document', async () => {
      const { status, data } = await api('/api/documents', {
        method: 'POST',
        body: {
          meta: {
            title: 'Test Post',
            slug: 'test-post',
            collection: 'posts',
            status: 'draft',
          },
          blocks: [
            { type: 'paragraph', children: [{ type: 'text', value: 'Hello world' }] },
          ],
        },
      });

      assert.equal(status, 201);
      assert.ok(data.id);
      assert.equal(data.meta.title, 'Test Post');
      assert.equal(data.meta.slug, 'test-post');
      assert.equal(data.meta.status, 'draft');
      docId = data.id;
    });

    it('reads the created document', async () => {
      const { status, data } = await api(`/api/documents/${docId}`);

      assert.equal(status, 200);
      assert.equal(data.id, docId);
      assert.equal(data.meta.title, 'Test Post');
      assert.equal(data.blocks.length, 1);
      assert.equal(data.blocks[0].type, 'paragraph');
    });

    it('updates a document', async () => {
      const { status, data } = await api(`/api/documents/${docId}`, {
        method: 'PUT',
        body: {
          meta: { title: 'Updated Post' },
          blocks: [
            { type: 'paragraph', children: [{ type: 'text', value: 'Updated content' }] },
            { type: 'heading', attrs: { level: 2 }, children: [{ type: 'text', value: 'New section' }] },
          ],
        },
      });

      assert.equal(status, 200);
      assert.equal(data.meta.title, 'Updated Post');
      assert.equal(data.blocks.length, 2);
    });

    it('PUT meta.image then null clears it', async () => {
      const set = await api(`/api/documents/${docId}`, { method: 'PUT', body: { meta: { image: '/media/a.jpg' } } });
      assert.equal(set.status, 200);
      assert.equal(set.data.meta.image, '/media/a.jpg');
      assert.equal((await api(`/api/documents/${docId}`)).data.meta.image, '/media/a.jpg');
      const cleared = await api(`/api/documents/${docId}`, { method: 'PUT', body: { meta: { image: null } } });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.meta.image, undefined);
      assert.equal((await api(`/api/documents/${docId}`)).data.meta.image, undefined);
    });

    it('POST accepts regions and a PUT without regions keeps them', async () => {
      const aside = [{ type: 'paragraph', children: [{ type: 'text', value: 'side' }] }];
      const made = await api('/api/documents', {
        method: 'POST',
        body: { meta: { title: 'Regions', slug: 'regions-doc', collection: 'pages', layout: 'sidebar-right' }, blocks: [], regions: { aside } },
      });
      assert.equal(made.status, 201);
      assert.deepEqual(made.data.regions, { aside });
      const put = await api(`/api/documents/${made.data.id}`, { method: 'PUT', body: { meta: { title: 'Regions 2' } } });
      assert.equal(put.status, 200);
      assert.deepEqual(put.data.regions, { aside });
      assert.equal(put.data.meta.layout, 'sidebar-right');
      const changed = await api(`/api/documents/${made.data.id}`, { method: 'PUT', body: { regions: { aside: [], nav: aside } } });
      assert.deepEqual(changed.data.regions, { aside: [], nav: aside });
      const bad = await api(`/api/documents/${made.data.id}`, { method: 'PUT', body: { regions: { head: aside } } });
      assert.equal(bad.status, 400);
    });

    it('a PUT without section keeps the stored one', async () => {
      const made = await api('/api/documents', {
        method: 'POST',
        body: { meta: { title: 'Sec', slug: 'sec-doc', collection: 'pages', section: 'teaching' }, blocks: [] },
      });
      assert.equal(made.data.meta.section, 'teaching');
      const put = await api(`/api/documents/${made.data.id}`, { method: 'PUT', body: { meta: { title: 'Sec 2' } } });
      assert.equal(put.data.meta.section, 'teaching');
      assert.equal((await api(`/api/documents/${made.data.id}`)).data.meta.section, 'teaching');
      const bad = await api(`/api/documents/${made.data.id}`, { method: 'PUT', body: { meta: { section: 'Bad Id' } } });
      assert.equal(bad.status, 400);
    });

    it('lists documents', async () => {
      const { status, data } = await api('/api/documents');

      assert.equal(status, 200);
      assert.ok(Array.isArray(data));
      assert.ok(data.length >= 1);
    });

    it('lists documents filtered by collection', async () => {
      const { status, data } = await api('/api/documents', {
        query: { collection: 'posts', status: 'draft' },
      });

      assert.equal(status, 200);
      assert.ok(data.some(d => d.id === docId));
    });

    it('deletes a document', async () => {
      const { status, data } = await api(`/api/documents/${docId}`, {
        method: 'DELETE',
      });

      assert.equal(status, 200);
      assert.equal(data.ok, true);

      // Verify it's gone
      const { status: getStatus } = await api(`/api/documents/${docId}`);
      assert.equal(getStatus, 404);
    });
  });

  describe('access', () => {
    const blocks = [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }];
    it('round-trips, survives saves that omit it, and rejects unknown levels', async () => {
      const meta = { title: 'Acc', slug: 'acc-doc', collection: 'posts', status: 'draft' };
      const created = await api('/api/documents', { method: 'POST', body: { meta: { ...meta, access: 'friends' }, blocks } });
      assert.equal(created.status, 201);
      assert.equal(created.data.meta.access, 'friends');
      const id = created.data.id;
      const put = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { title: 'Acc 2' } } });
      assert.equal(put.data.meta.access, 'friends');
      const again = await api('/api/documents', { method: 'POST', body: { id, meta, blocks } });
      assert.equal(again.data.meta.access, 'friends');
      assert.equal((await api(`/api/documents/${id}`)).data.meta.access, 'friends');
      const bad = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { access: 'family' } } });
      assert.equal(bad.status, 400);
      const pub = await api(`/api/documents/${id}`, { method: 'PUT', body: { meta: { access: 'public' } } });
      assert.equal(pub.data.meta.access, undefined);
    });
  });

  describe('collections', () => {
    before(async () => {
      // Seed some documents in different collections
      await api('/api/documents', {
        method: 'POST',
        body: {
          meta: { title: 'Post A', slug: 'post-a', collection: 'posts', status: 'published', published: '2024-01-01' },
          blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Post A' }] }],
        },
      });
      await api('/api/documents', {
        method: 'POST',
        body: {
          meta: { title: 'Page A', slug: 'page-a', collection: 'pages', status: 'published', published: '2024-01-02' },
          blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'Page A' }] }],
        },
      });
    });

    it('lists collection names', async () => {
      const { status, data } = await api('/api/collections');

      assert.equal(status, 200);
      assert.ok(Array.isArray(data));
      assert.ok(data.includes('posts'));
      assert.ok(data.includes('pages'));
    });
  });

  describe('search', () => {
    it('requires query parameter', async () => {
      const { status, data } = await api('/api/search');

      assert.equal(status, 400);
      assert.ok(data.error);
    });

    it('finds documents by content', async () => {
      const { status, data } = await api('/api/search', {
        query: { q: 'Post' },
      });

      assert.equal(status, 200);
      assert.ok(Array.isArray(data));
      assert.ok(data.length >= 1);
    });
  });

  describe('validation', () => {
    it('rejects documents without required meta', async () => {
      const { status, data } = await api('/api/documents', {
        method: 'POST',
        body: {
          meta: { title: 'No slug or collection' },
          blocks: [],
        },
      });

      assert.equal(status, 400);
      assert.ok(data.error);
      assert.ok(data.errors);
      assert.ok(data.errors.length > 0);
    });

    it('rejects updates with invalid status', async () => {
      // Create a valid doc first
      const { data: created } = await api('/api/documents', {
        method: 'POST',
        body: {
          meta: { title: 'Valid', slug: 'valid-test', collection: 'posts', status: 'draft' },
          blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }],
        },
      });

      const { status, data } = await api(`/api/documents/${created.id}`, {
        method: 'PUT',
        body: {
          meta: { status: 'bogus' },
        },
      });

      assert.equal(status, 400);
      assert.ok(data.errors.some(e => e.includes('status')));
    });
  });

  describe('media', () => {
    const jpeg = (w, h, pad = 0) => Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]),
      Buffer.alloc(pad),
    ]);
    const png = (w, h, pad = 0) => {
      const head = Buffer.alloc(8 + 4 + 4 + 13);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
      head.writeUInt32BE(13, 8);
      head.write('IHDR', 12);
      head.writeUInt32BE(w, 16);
      head.writeUInt32BE(h, 20);
      return Buffer.concat([head, Buffer.alloc(pad)]);
    };
    const upload = (bytes, name, fields = {}) => {
      const form = new FormData();
      form.append('file', new Blob([bytes]), name);
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      return api('/api/media', { method: 'POST', form });
    };
    const sha = (f) => createHash('sha1').update(readFileSync(join(MEDIA_DIR, f))).digest('hex');
    const files = () => readdirSync(MEDIA_DIR).sort();

    it('lists media (initially empty)', async () => {
      const { status, data } = await api('/api/media');

      assert.equal(status, 200);
      assert.ok(Array.isArray(data));
    });

    it('upload names the file from its original name', async () => {
      const { status, data } = await upload(jpeg(40, 30), 'Garden Path.JPG');
      assert.equal(status, 201);
      assert.match(data.filename, /^garden-path-[0-9a-f]{6}\.jpg$/);
      assert.equal(data.original_name, 'Garden Path.JPG');
      assert.equal(data.mime_type, 'image/jpeg');
      assert.equal(data.kind, 'image');
      assert.equal(data.width, 40);
      assert.equal(data.height, 30);
      assert.equal(data.alt, null);
      assert.equal(data.missing, false);
      assert.deepEqual(data.usedIn, []);
      assert.equal(data.src, `/media/${data.filename}`);
      assert.equal(data.large, false);
      assert.ok(existsSync(join(MEDIA_DIR, data.filename)));
    });

    it('upload removes where a photo was taken, keeping its turn', async () => {
      const exif = Buffer.from([
        ...Buffer.from('Exif\0\0MM'), 0, 42, 0, 0, 0, 8,
        0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38, 0, 0, 0, 0,
        ...Buffer.from('GPSLatitude 40.7'),
      ]);
      const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255]), exif]);
      const plain = jpeg(40, 30);
      const tagged = Buffer.concat([plain.subarray(0, 2), app1, plain.subarray(2)]);
      const { status, data } = await upload(tagged, 'pocket.jpg');
      assert.equal(status, 201);
      const stored = readFileSync(join(MEDIA_DIR, data.filename));
      assert.equal(stored.includes(Buffer.from('GPSLatitude')), false);
      assert.equal(stored.includes(Buffer.from('Exif')), true, 'the Orientation stays');
      assert.equal(data.size, stored.length);
      assert.equal(data.width, 40);
    });

    it('upload with alt "" stores decorative', async () => {
      const { data } = await upload(jpeg(2, 2), 'deco.jpg', { alt: '' });
      assert.equal(data.alt, '');
    });

    it('a PNG named .jpg is stored as png', async () => {
      const { data } = await upload(png(3, 4), 'sneaky.jpg');
      assert.match(data.filename, /^sneaky-[0-9a-f]{6}\.png$/);
      assert.equal(data.mime_type, 'image/png');
    });

    it('unsupported content is refused', async () => {
      const before = files();
      const { status, data } = await upload(Buffer.from('just some text'), 'a.jpg');
      assert.equal(status, 415);
      assert.ok(data.error.includes('a.jpg'));
      assert.deepEqual(files(), before);
    });

    it('files over 25 MB are refused', async () => {
      const before = files();
      const { status, data } = await upload(jpeg(1, 1, 26_214_400 - 21 + 1), 'huge.jpg');
      assert.equal(status, 413);
      assert.ok(data.error.includes('25 MB'));
      assert.deepEqual(files(), before);
    });

    it('a declared size far past the limit is refused before reading (Content-Length)', async () => {
      const { status, data } = await upload(Buffer.alloc(28_000_000), 'enormous.jpg');
      assert.equal(status, 413);
      assert.match(data.error, /^This file is too large \(26\.7 MB\); the limit is 25 MB/);
      assert.ok(data.error.includes('25 MB'));
    });

    /** POST a chunked multipart body (no Content-Length) of `chunks` x 1 MiB of file data. */
    const chunkedUpload = (chunks) => new Promise((resolve, reject) => {
      const boundary = 'xBOUNDARYx';
      let answer;
      const r = request({
        host: '127.0.0.1', port, path: '/api/media', method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Transfer-Encoding': 'chunked' },
      }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          answer = { status: res.statusCode, data: JSON.parse(text) };
          r.destroy(); // enough: stop sending the rest
          resolve(answer);
        });
      });
      r.on('error', (err) => { if (!answer) reject(err); });
      (async () => {
        r.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="stream.jpg"\r\n\r\n`);
        for (let i = 0; i < chunks && !answer; i++) {
          // Honour backpressure: the server stops reading once it has answered.
          if (!r.write(Buffer.alloc(1_048_576))) await new Promise((ok) => r.once('drain', ok).once('close', ok));
        }
        if (!answer) r.end(`\r\n--${boundary}--\r\n`);
      })().catch(() => {});
    });

    it('a chunked body past the limit is cut off by the body limit', async () => {
      const before = files();
      const { status, data } = await chunkedUpload(30);
      assert.equal(status, 413);
      assert.match(data.error, /^This file is too large \(26\.[01] MB\); the limit is 25 MB/);
      assert.deepEqual(files(), before);
    });

    it('large files carry a note', async () => {
      const { status, data } = await upload(png(1, 1, 5_242_881 - 29), 'big.png');
      assert.equal(status, 201);
      assert.equal(data.size, 5_242_881);
      assert.equal(data.large, true);
    });

    it('two uploads with the same name get different files', async () => {
      const a = await upload(jpeg(1, 1), 'same.jpg');
      const b = await upload(jpeg(1, 1), 'same.jpg');
      assert.notEqual(a.data.filename, b.data.filename);
      assert.ok(existsSync(join(MEDIA_DIR, a.data.filename)) && existsSync(join(MEDIA_DIR, b.data.filename)));
    });

    it('media access: public by default, set on upload and by PUT, validated', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'acc.jpg');
      assert.equal(item.access, 'public');
      const put = (body) => api(`/api/media/${item.id}`, { method: 'PUT', body });
      const set = await put({ access: 'friends' });
      assert.equal(set.status, 200);
      assert.equal(set.data.access, 'friends');
      assert.equal((await api('/api/media')).data.find((m) => m.id === item.id).access, 'friends');
      assert.equal((await put({ access: 'secret' })).status, 400);
      assert.equal((await put({ access: 'private', alt: 'x' })).data.alt, 'x');
      const up = await upload(jpeg(2, 2), 'acc2.jpg', { access: 'private' });
      assert.equal(up.data.access, 'private');
      assert.equal((await upload(jpeg(3, 3), 'acc3.jpg', { access: 'nope' })).status, 400);
    });

    it('alt edit keeps three states', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'alt.jpg');
      const put = (alt) => api(`/api/media/${item.id}`, { method: 'PUT', body: { alt } });
      assert.equal((await put('A cat')).data.alt, 'A cat');
      assert.equal((await put('')).data.alt, '');
      const cleared = await put(null);
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.alt, null);
      const bad = await put(3);
      assert.equal(bad.status, 400);
      assert.equal(bad.data.error, 'alt must be text or null');
      assert.equal((await api('/api/media/nope', { method: 'PUT', body: { alt: 'x' } })).status, 404);
    });

    it('edited copy', async () => {
      const { data: src } = await upload(jpeg(8, 6, 50), 'Garden Path.JPG', { alt: 'A path' });
      const before = sha(src.filename);
      const { status, data } = await upload(jpeg(4, 3), 'whatever.jpg', { edited_from: src.filename, alt: 'ignored' });
      assert.equal(status, 201);
      assert.match(data.filename, /^garden-path-edited-[0-9a-f]{6}\.jpg$/);
      assert.equal(data.alt, 'A path');
      assert.equal(data.original_name, 'Garden Path.JPG');
      assert.equal(data.edited_from, src.filename);
      const list = (await api('/api/media')).data;
      assert.equal(list.find((m) => m.id === src.id).edited_from, null);
      assert.equal(sha(src.filename), before);
      const again = await upload(jpeg(4, 3), 'x.jpg', { edited_from: data.filename });
      assert.match(again.data.filename, /^garden-path-edited-[0-9a-f]{6}\.jpg$/);

      const gone = await upload(jpeg(1, 1), 'x.jpg', { edited_from: 'nothing-here.jpg' });
      assert.equal(gone.status, 400);
      assert.equal(gone.data.error, 'The image being edited is no longer in the library.');
    });

    /** A document using `src` in a figure, with the given status. */
    const docUsing = async (title, status, block) => {
      const { data } = await api('/api/documents', {
        method: 'POST',
        body: { meta: { title, slug: title.toLowerCase().replace(/\W+/g, '-'), collection: 'posts', status }, blocks: [block] },
      });
      return data;
    };
    const figure = (src) => ({ type: 'figure', attrs: { src, alt: 'x' } });

    it('list marks missing files and usage', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'listed.jpg');
      const doc = await docUsing('Lists media', 'published', figure(item.src));
      let found = (await api('/api/media')).data.find((m) => m.id === item.id);
      assert.deepEqual(found.usedIn, [{ id: doc.id, title: 'Lists media', status: 'published' }]);
      assert.equal(found.missing, false);
      rmSync(join(MEDIA_DIR, item.filename));
      found = (await api('/api/media')).data.find((m) => m.id === item.id);
      assert.equal(found.missing, true);
      const all = (await api('/api/media')).data;
      const created = all.map((m) => m.created);
      assert.deepEqual(created, [...created].sort().reverse());
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
    });

    it('delete is refused while a published post uses the file', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'guarded.jpg');
      const doc = await docUsing('Guard figure', 'published', figure(item.src));
      const { status, data } = await api(`/api/media/${item.id}`, { method: 'DELETE' });
      assert.equal(status, 409);
      assert.equal(data.error, 'Used by published posts. Remove it from them and Update first.');
      assert.deepEqual(data.posts, [{ id: doc.id, title: 'Guard figure' }]);
      assert.ok(existsSync(join(MEDIA_DIR, item.filename)));
      assert.equal((await api('/api/media')).data.some((m) => m.id === item.id), true);
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
    });

    it('delete is refused while a published post links the file', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'linked.jpg');
      const link = { type: 'paragraph', children: [{ type: 'link', attrs: { href: item.src }, children: [{ type: 'text', value: 'file' }] }] };
      const doc = await docUsing('Guard link', 'published', link);
      const { status, data } = await api(`/api/media/${item.id}`, { method: 'DELETE' });
      assert.equal(status, 409);
      assert.deepEqual(data.posts, [{ id: doc.id, title: 'Guard link' }]);
      assert.ok(existsSync(join(MEDIA_DIR, item.filename)));
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
    });

    it('collection items count as uses: listed under Used in, and a published item blocks delete', async () => {
      const { data: pub } = await upload(jpeg(1, 1), 'item-photo.jpg');
      const { data: draftOnly } = await upload(jpeg(1, 1), 'item-draft.jpg');
      const catalog = createCatalog(db, { title: 'Retro games', design: { fields: [], lists: [], grading: null, sort: ['title'] } });
      const shown = createItem(db, catalog.id, { title: 'Zelda', status: 'published', photos: [{ file: pub.filename, main: true }] });
      const drafted = createItem(db, catalog.id, { title: 'Mario', photos: [{ file: pub.filename }, { file: draftOnly.filename }] });

      const found = (await api('/api/media')).data.find((m) => m.id === pub.id);
      assert.deepEqual(found.usedIn, [
        { title: 'Retro games: Mario', status: 'draft', catalogId: catalog.id, itemId: drafted.id },
        { title: 'Retro games: Zelda', status: 'published', catalogId: catalog.id, itemId: shown.id },
      ]);
      const refused = await api(`/api/media/${pub.id}`, { method: 'DELETE' });
      assert.equal(refused.status, 409);
      assert.match(refused.data.error, /collection items/);
      assert.deepEqual(refused.data.posts, [{ title: 'Retro games: Zelda', catalogId: catalog.id, itemId: shown.id }]);
      assert.ok(existsSync(join(MEDIA_DIR, pub.filename)));

      // A draft item does not block; it is named like a draft post.
      const gone = await api(`/api/media/${draftOnly.id}`, { method: 'DELETE' });
      assert.equal(gone.status, 200);
      assert.deepEqual(gone.data.drafts.map((d) => d.title), ['Retro games: Mario']);
      db.prepare('DELETE FROM catalog_items WHERE catalog_id = ?').run(catalog.id);
      db.prepare('DELETE FROM catalogs WHERE id = ?').run(catalog.id);
    });

    it('an odd filename gets an encoded src, and a published post using it blocks delete', async () => {
      writeFileSync(join(MEDIA_DIR, 'a#1.jpg'), jpeg(1, 1));
      db.prepare(`INSERT INTO media (id, filename, original_name, mime_type, size, width, height, alt, edited_from, created)
        VALUES ('oddname1', 'a#1.jpg', 'a#1.jpg', 'image/jpeg', 10, 1, 1, 'x', NULL, '2026-11-07T00:00:00Z')`).run();
      const item = (await api('/api/media')).data.find((m) => m.id === 'oddname1');
      assert.equal(item.src, '/media/a%231.jpg');
      const doc = await docUsing('Odd name', 'published', figure(item.src));
      const found = (await api('/api/media')).data.find((m) => m.id === 'oddname1');
      assert.deepEqual(found.usedIn, [{ id: doc.id, title: 'Odd name', status: 'published' }]);
      const { status, data } = await api('/api/media/oddname1', { method: 'DELETE' });
      assert.equal(status, 409);
      assert.deepEqual(data.posts, [{ id: doc.id, title: 'Odd name' }]);
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
      assert.equal((await api('/api/media/oddname1', { method: 'DELETE' })).status, 200);
    });

    it('delete is refused while a published card links the file', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'carded.jpg');
      const card = { type: 'card', attrs: { href: item.src }, children: [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }] };
      const doc = await docUsing('Guard card', 'published', card);
      const { status } = await api(`/api/media/${item.id}`, { method: 'DELETE' });
      assert.equal(status, 409);
      await api(`/api/documents/${doc.id}`, { method: 'DELETE' });
    });

    it('a failed insert leaves no file behind', async () => {
      const before = files();
      db.exec("CREATE TRIGGER fail_media BEFORE INSERT ON media BEGIN SELECT RAISE(ABORT, 'boom'); END");
      const errors = mock.method(console, 'error', () => {});
      try {
        const { status } = await upload(jpeg(1, 1), 'doomed.jpg');
        assert.equal(status, 500);
      } finally {
        errors.mock.restore();
        db.exec('DROP TRIGGER fail_media');
      }
      assert.deepEqual(files(), before);
    });

    it('delete of a draft-only file removes it', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'drafty.jpg');
      const doc = await docUsing('Draft user', 'draft', figure(item.src));
      const { status, data } = await api(`/api/media/${item.id}`, { method: 'DELETE' });
      assert.equal(status, 200);
      assert.deepEqual(data, { ok: true, drafts: [{ id: doc.id, title: 'Draft user' }] });
      assert.ok(!existsSync(join(MEDIA_DIR, item.filename)));
      assert.equal((await api('/api/media')).data.some((m) => m.id === item.id), false);
      assert.equal((await api(`/api/media/${item.id}`, { method: 'DELETE' })).status, 404);
    });

    it('delete of a missing file removes the entry', async () => {
      const { data: item } = await upload(jpeg(1, 1), 'vanished.jpg');
      rmSync(join(MEDIA_DIR, item.filename));
      const { status, data } = await api(`/api/media/${item.id}`, { method: 'DELETE' });
      assert.equal(status, 200);
      assert.deepEqual(data, { ok: true, drafts: [] });
      assert.equal((await api('/api/media')).data.some((m) => m.id === item.id), false);
    });
  });

  describe('config', () => {
    it('returns null for unset key', async () => {
      const { status, data } = await api('/api/config/nonexistent');

      assert.equal(status, 200);
      assert.equal(data.key, 'nonexistent');
      assert.equal(data.value, null);
    });

    it('sets and gets a config value', async () => {
      const { status: putStatus, data: putData } = await api('/api/config/theme', {
        method: 'PUT',
        body: { value: 'ocean' },
      });

      assert.equal(putStatus, 200);
      assert.equal(putData.key, 'theme');
      assert.equal(putData.value, 'ocean');

      const { status: getStatus, data: getData } = await api('/api/config/theme');

      assert.equal(getStatus, 200);
      assert.equal(getData.value, 'ocean');
    });

    it('overwrites an existing config value', async () => {
      await api('/api/config/theme', {
        method: 'PUT',
        body: { value: 'ocean' },
      });

      await api('/api/config/theme', {
        method: 'PUT',
        body: { value: 'mono' },
      });

      const { data } = await api('/api/config/theme');
      assert.equal(data.value, 'mono');
    });

    it('lists all config values', async () => {
      await api('/api/config/site_title', {
        method: 'PUT',
        body: { value: 'My Site' },
      });

      const { status, data } = await api('/api/config');

      assert.equal(status, 200);
      assert.equal(typeof data, 'object');
      assert.ok('site_title' in data);
      assert.equal(data.site_title, 'My Site');
    });

    it('rejects PUT without value field', async () => {
      const { status, data } = await api('/api/config/bad', {
        method: 'PUT',
        body: {},
      });

      assert.equal(status, 400);
      assert.ok(data.error);
    });
  });

  describe('error handling', () => {
    it('returns 404 for non-existent document', async () => {
      const { status, data } = await api('/api/documents/nonexistent');

      assert.equal(status, 404);
      assert.ok(data.error);
    });

    it('returns 400 for PUT without body', async () => {
      // Create a doc first
      const { data: created } = await api('/api/documents', {
        method: 'POST',
        body: {
          meta: { title: 'Temp', slug: 'temp-err', collection: 'posts', status: 'draft' },
          blocks: [{ type: 'paragraph', children: [{ type: 'text', value: 'x' }] }],
        },
      });

      // PUT without JSON content-type
      const res = await fetch(`http://localhost:${port}/api/documents/${created.id}`, {
        method: 'PUT',
      });
      const data = await res.json();

      assert.equal(res.status, 400);
      assert.ok(data.error);
    });
  });
});

describe('published fingerprint and live state', () => {
  /** A fresh in-memory API; returns { call(path, opts), db, close }. */
  async function fresh(options) {
    const mem = new Database(':memory:');
    migrate(mem);
    const router = createRouter();
    mountApi(router, mem, { rootDir: join(__dirname, '..', '..'), mediaDir: MEDIA_DIR, ...options });
    const srv = createServer(async (req, res) => {
      if (!(await router.handle(req, res))) sendJson(res, 404, { error: 'Not found' });
    });
    await new Promise((resolve) => srv.listen(0, resolve));
    const base = `http://localhost:${srv.address().port}`;
    const call = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, {
        method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: await res.json() };
    };
    return { call, db: mem, close: () => { srv.close(); mem.close(); } };
  }
  const para = (value) => ({ type: 'paragraph', children: [{ type: 'text', value }] });
  const body = (text = 'Hi.', meta = {}) => ({ meta: { title: 'FP', slug: 'fp', collection: 'posts', ...meta }, blocks: [para(text)] });

  for (const [mode, options] of [['statusByActions', { statusByActions: true }], ['vp serve', {}]]) {
    it(`PUT keeps the stored published_fingerprint and ignores the client's (${mode})`, async () => {
      const api2 = await fresh(options);
      try {
        const { data: created } = await api2.call('/api/documents', { method: 'POST', body: body('Hi.', { published_fingerprint: 'client' }) });
        assert.equal(created.meta.published_fingerprint, undefined);
        // Stand in for Publish: store a fingerprint directly.
        api2.db.prepare('UPDATE documents SET published_fingerprint = ? WHERE id = ?').run('stored-fp', created.id);
        const put = await api2.call(`/api/documents/${created.id}`, { method: 'PUT', body: { meta: { published_fingerprint: 'client' }, blocks: [para('Hi.')] } });
        assert.equal(put.data.meta.published_fingerprint, 'stored-fp');
        const again = await api2.call('/api/documents', { method: 'POST', body: { id: created.id, ...body('Hi.', { published_fingerprint: 'client' }) } });
        assert.equal(again.data.meta.published_fingerprint, 'stored-fp');
        const stripped = await api2.call(`/api/documents/${created.id}`, { method: 'PUT', body: { meta: { published_fingerprint: null }, blocks: [para('Hi.')] } });
        assert.equal(stripped.data.meta.published_fingerprint, 'stored-fp');
      } finally {
        api2.close();
      }
    });
  }

  it('GET returns live', async () => {
    const api2 = await fresh({ statusByActions: true });
    try {
      const { data: created } = await api2.call('/api/documents', { method: 'POST', body: body() });
      assert.equal((await api2.call(`/api/documents/${created.id}`)).data.live, 'draft');
      api2.db.prepare("UPDATE documents SET status = 'published' WHERE id = ?").run(created.id);
      assert.equal((await api2.call(`/api/documents/${created.id}`)).data.live, 'live-changed');
    } finally {
      api2.close();
    }
  });

  it("PUT returns live 'live-changed' after a block edit and 'live' after the edit is undone", async () => {
    const api2 = await fresh({ statusByActions: true });
    try {
      const { data: created } = await api2.call('/api/documents', { method: 'POST', body: body('Hi.') });
      // Publish by hand: published status plus the fingerprint of the saved content.
      const { publishedFingerprint } = await import('../../src/app/published-fingerprint.js');
      api2.db.prepare("UPDATE documents SET status = 'published', published_fingerprint = ? WHERE id = ?").run(publishedFingerprint(created), created.id);
      const url = `/api/documents/${created.id}`;
      const same = await api2.call(url, { method: 'PUT', body: { blocks: [para('Hi.')] } });
      assert.equal(same.data.live, 'live');
      const edited = await api2.call(url, { method: 'PUT', body: { blocks: [para('Changed.')] } });
      assert.equal(edited.data.live, 'live-changed');
      const undone = await api2.call(url, { method: 'PUT', body: { blocks: [para('Hi.')] } });
      assert.equal(undone.data.live, 'live');
    } finally {
      api2.close();
    }
  });
});
