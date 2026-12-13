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

describe('a cover that cannot be fetched (real routes, real lookup)', () => {
  let root, app, id, books, games, mode, matchId, gameMatchId;
  const url = (path) => `${app.url}/api/sites/${id}${path}`;
  async function send(method, path, body) {
    const res = await fetch(url(path), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-cover-fail-'));
    const env = { VP_CONFIG_DIR: join(root, 'config') };
    updateService('igdb', { key: 'cid\nSECRET-xyz' }, env);
    const site = join(root, 'site');
    mkdirSync(join(site, 'src'), { recursive: true });
    writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'site', devDependencies: { 'cook-ssg': '^2.4.0' } }));
    const fetchFake = async (u) => {
      u = String(u);
      if (u.startsWith('https://id.twitch.tv/')) return new Response(fx('igdb-token.json'));
      if (u.startsWith('https://api.igdb.com/')) return new Response(fx('igdb-zelda.json'));
      if (u.includes('/api/books')) return new Response(fx('ol-books-isbn.json'));
      if (u.includes('/search.json')) return new Response(fx('ol-search-hobbit.json'));
      // Everything else is a cover (images.igdb.com, covers.openlibrary.org).
      if (mode === 'timeout') return new Promise(() => {});
      if (mode === 'network') throw new TypeError('fetch failed');
      return new Response('boom', { status: 503 });
    };
    const lookup = createLookup({ env, fetch: fetchFake, lookupHost: async () => [{ address: '93.184.216.34' }], timeoutMs: 100 });
    app = await startApp({ port: 0, env, git: fakeGit, lookup });
    id = (await (await fetch(`${app.url}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: site, name: 'Site' }),
    })).json()).id;
    books = (await send('POST', '/catalogs', { title: 'Books', template: 'books' })).data;
    games = (await send('POST', '/catalogs', { title: 'Games', template: 'retro-games' })).data;
    const b = await send('POST', `/catalogs/${books.id}/lookup`, { query: '9780261103344' });
    matchId = b.data.matches[0];
    const g = await send('POST', `/catalogs/${games.id}/lookup`, { query: 'zelda' });
    gameMatchId = g.data.matches[0];
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  for (const m of ['5xx', 'timeout', 'network']) {
    for (const [label, cat, getMatch] of [['book', () => books, () => matchId], ['game', () => games, () => gameMatchId]]) {
      it(`${label} cover, ${m}: 502 with the plain message and no source name`, async () => {
        mode = m;
        const match = getMatch();
        assert.ok(match?.hasCover, 'the fixture match has a cover');
        const res = await fetch(url(`/catalogs/${cat().id}/lookup/cover/${match.source}/${encodeURIComponent(match.id)}`));
        const data = await res.json();
        assert.equal(res.status, 502, JSON.stringify([data, match]));
        assert.equal(data.error, "That cover couldn't be fetched.");
        assert.ok(!/IGDB|UPCitemdb|Open Library/i.test(JSON.stringify(data)));
      });
    }
  }
});
