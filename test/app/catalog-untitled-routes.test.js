import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { createLookup } from '../../src/lookup/index.js';
import { updateService } from '../../src/services/store.js';
import { slugify } from '../../src/catalogs/model.js';

const fakeGit = {
  cloneRepo: async () => {},
  changedFiles: async () => [],
  pullFastForward: async () => ({}),
  gitStatus: async () => ({ isRepo: false }),
};
const fx = (n) => readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url), 'utf8');

describe('untitled items in a lookup collection (real routes)', () => {
  let root, app, id, books, games, comics;
  const url = (path) => `${app.url}/api/sites/${id}${path}`;
  async function send(method, path, body) {
    const res = await fetch(url(path), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  const make = async (title, template) => (await send('POST', '/catalogs', { title, template })).data;

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-untitled-'));
    const site = join(root, 'site');
    mkdirSync(join(site, 'src'), { recursive: true });
    writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'site', devDependencies: { 'cook-ssg': '^2.4.0' } }));
    app = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config') }, git: fakeGit });
    id = (await (await fetch(`${app.url}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: site, name: 'Site' }),
    })).json()).id;
    books = await make('Books', 'books');
    games = await make('Games', 'retro-games');
    comics = await make('Comics', 'us-coins');
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('an empty title creates an item in a books collection, named "item"', async () => {
    const r = await send('POST', `/catalogs/${books.id}/items`, { title: '' });
    assert.equal(r.status, 201);
    assert.equal(r.data.title, '');
    assert.equal(r.data.slug, 'item');
    const r2 = await send('POST', `/catalogs/${books.id}/items`, { title: '   ' });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.slug, 'item-2');
  });

  it('an empty title is accepted in a games collection and refused in one without a lookup', async () => {
    assert.equal((await send('POST', `/catalogs/${games.id}/items`, { title: '' })).status, 201);
    const r = await send('POST', `/catalogs/${comics.id}/items`, { title: '' });
    assert.equal(r.status, 400);
    assert.deepEqual(r.data.errors, ['Title is required']);
  });

  it('a collection with the lookup switched off refuses an empty title', async () => {
    const off = await make('Off', 'books');
    const d = { ...off.design, lookup: 'off' };
    await send('PUT', `/catalogs/${off.id}`, { design: d });
    assert.equal((await send('POST', `/catalogs/${off.id}/items`, { title: '' })).status, 400);
  });

  it('Save after a lookup sets the title and the address (slug follows the title)', async () => {
    const made = (await send('POST', `/catalogs/${books.id}/items`, { title: '' })).data;
    const put = await send('PUT', `/catalogs/${books.id}/items/${made.id}`, { title: 'The Hobbit', slug: slugify('The Hobbit') });
    assert.equal(put.status, 200);
    assert.equal(put.data.title, 'The Hobbit');
    assert.equal(put.data.slug, 'the-hobbit');
  });

  it('Save of a still-untitled draft works in a lookup collection, not elsewhere', async () => {
    const made = (await send('POST', `/catalogs/${books.id}/items`, { title: '' })).data;
    const put = await send('PUT', `/catalogs/${books.id}/items/${made.id}`, { title: '', description: 'later' });
    assert.equal(put.status, 200);
    const c = (await send('POST', `/catalogs/${comics.id}/items`, { title: 'A' })).data;
    const bad = await send('PUT', `/catalogs/${comics.id}/items/${c.id}`, { title: '' });
    assert.equal(bad.status, 400);
  });
});
