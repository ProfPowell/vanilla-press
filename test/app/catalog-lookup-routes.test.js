import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, isQueuedWrite } from '../../src/app/server.js';
import { LookupError } from '../../src/lookup/http.js';
import { createLookup } from '../../src/lookup/index.js';
import { phoneMayAsk } from '../../src/app/phone.js';
import { validateDesign } from '../../src/catalogs/model.js';

const fakeGit = {
  cloneRepo: async () => {},
  changedFiles: async () => [],
  pullFastForward: async () => ({}),
  gitStatus: async () => ({ isRepo: false }),
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('collection lookup routes', () => {
  let root, app, id, books, comics;
  const calls = [];
  let behave = null;
  const fake = {
    async find(kind, input) {
      calls.push({ kind, input });
      if (behave) return behave(kind, input);
      return { matches: [{ source: 'openlibrary', id: 'OL1M', title: 'Dune', line: 'Frank Herbert', hasCover: true, fields: {}, lists: {}, credit: {} }] };
    },
    async cover(source, mid) {
      calls.push({ cover: [source, mid] });
      if (source === 'openlibrary' && mid === 'OL1M') return { bytes: new Uint8Array(PNG), type: 'image/png', credit: {} };
      if (mid === 'BROKEN') return null;
      if (mid === 'BOOM') throw new Error('kaboom with detail');
      return { expired: true };
    },
  };

  const url = (path) => `${app.url}/api/sites/${id}${path}`;
  async function post(path, body) {
    const res = await fetch(url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  const make = async (title, template) => (await post('/catalogs', { title, template })).data;

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-lookup-routes-'));
    const site = join(root, 'site');
    mkdirSync(join(site, 'src'), { recursive: true });
    writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'site', devDependencies: { 'cook-ssg': '^2.4.0' } }));
    app = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config') }, git: fakeGit, lookup: fake });
    id = (await (await fetch(`${app.url}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: site, name: 'Site' }),
    })).json()).id;
    books = await make('Books', 'books');
    comics = await make('Comics', 'us-coins');
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('a typed query finds matches and says which kind of lookup ran', async () => {
    const r = await post(`/catalogs/${books.id}/lookup`, { query: 'dune' });
    assert.equal(r.status, 200);
    assert.equal(r.data.kind, 'books');
    assert.equal(r.data.matches[0].title, 'Dune');
    assert.deepEqual(calls.at(-1), { kind: 'books', input: { query: 'dune' } });
  });

  it('a multipart photo is read as a barcode image', async () => {
    const boundary = '----lk';
    const form = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await fetch(url(`/catalogs/${books.id}/lookup`), { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: form });
    assert.equal(res.status, 200);
    const { input } = calls.at(-1);
    assert.ok(input.image instanceof Uint8Array);
    assert.equal(input.image.length, PNG.length);
  });

  it('a multipart request without a file is a 400', async () => {
    const boundary = '----lk';
    const res = await fetch(url(`/catalogs/${books.id}/lookup`), { method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: `--${boundary}\r\nContent-Disposition: form-data; name="x"\r\n\r\ny\r\n--${boundary}--\r\n` });
    assert.equal(res.status, 400);
  });

  it('a query that is too long, or not text, is a 400', async () => {
    const long = await post(`/catalogs/${books.id}/lookup`, { query: 'a'.repeat(201) });
    assert.equal(long.status, 400);
    assert.match(long.data.error, /Search for something shorter \(200 characters at most\)/);
    assert.equal((await post(`/catalogs/${books.id}/lookup`, {})).status, 400);
  });

  it('a problem with the input is 400, a source failing is 502, and an unexpected error is not shown', async () => {
    behave = () => { throw new LookupError('That code doesn\'t look right (the check digit is wrong). Check it and try again.', undefined, 'input'); };
    const bad = await post(`/catalogs/${books.id}/lookup`, { query: '9780306406158' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /check digit/);
    behave = () => { throw new LookupError("Open Library didn't answer; try again or fill it in by hand."); };
    const down = await post(`/catalogs/${books.id}/lookup`, { query: 'dune' });
    assert.equal(down.status, 502);
    assert.match(down.data.error, /Open Library/);
    behave = null;
  });

  it('an unexpected error is a plain 502 and is logged without more than its name and message', async () => {
    const logged = [];
    const orig = console.error;
    console.error = (...a) => logged.push(a);
    try {
      behave = () => { throw new TypeError('secret detail at /Users/x/file.js'); };
      const r = await post(`/catalogs/${books.id}/lookup`, { query: 'dune' });
      assert.equal(r.status, 502);
      assert.deepEqual(r.data, { error: 'That lookup failed. Try again.' });
      const c = await fetch(url(`/catalogs/${books.id}/lookup/cover/openlibrary/BOOM`));
      assert.equal(c.status, 502);
      assert.deepEqual(await c.json(), { error: 'That lookup failed. Try again.' });
    } finally { console.error = orig; behave = null; }
    assert.ok(logged.length >= 2);
    for (const line of logged) assert.ok(!line.some((x) => typeof x === 'object' && x && x.stack), 'no stack is logged');
    assert.match(String(logged[0].join(' ')), /TypeError/);
  });

  it('a cover that is known but cannot be fetched is 502; an unknown or expired one is 410', async () => {
    const broken = await fetch(url(`/catalogs/${books.id}/lookup/cover/openlibrary/BROKEN`));
    assert.equal(broken.status, 502);
    assert.deepEqual(await broken.json(), { error: "That cover couldn't be fetched." });
    const gone = await fetch(url(`/catalogs/${books.id}/lookup/cover/openlibrary/NOPE`));
    assert.equal(gone.status, 410);
    assert.deepEqual(await gone.json(), { error: 'Look it up again; that result has expired.' });
  });

  it('a collection with no lookup is a 409', async () => {
    const r = await post(`/catalogs/${comics.id}/lookup`, { query: 'dune' });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'This collection has no lookup. Choose Books or Games in its design.');
    assert.equal((await fetch(url(`/catalogs/${comics.id}/lookup/cover/openlibrary/OL1M`))).status, 409);
    assert.equal((await post('/catalogs/nope/lookup', { query: 'x' })).status, 404);
  });

  it('the design key picks the lookup', async () => {
    const full = (await (await fetch(url(`/catalogs/${comics.id}`))).json());
    const put = await fetch(url(`/catalogs/${comics.id}`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: { ...full.design, lookup: 'games' } }) });
    assert.equal(put.status, 200);
    assert.equal((await post(`/catalogs/${comics.id}/lookup`, { query: 'zelda' })).data.kind, 'games');
    const bad = await fetch(url(`/catalogs/${comics.id}`), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: { ...full.design, lookup: 'music' } }) });
    assert.equal(bad.status, 400);
  });

  it('a cover comes with its real type and no sniffing', async () => {
    const res = await fetch(url(`/catalogs/${books.id}/lookup/cover/openlibrary/OL1M`));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('content-length'), String(PNG.length));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'private, max-age=1800');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  });

  it('a cover is only fetched for a match this lookup produced', async () => {
    const fetched = [];
    const real = createLookup({
      env: { VP_CONFIG_DIR: join(root, 'config') },
      fetch: async (u) => {
        fetched.push(String(u));
        return new Response(JSON.stringify({ 'ISBN:9780441172719': { title: 'Dune', authors: [{ name: 'Frank Herbert' }], cover: { large: 'https://covers.openlibrary.org/b/id/1-L.jpg' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const app2 = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config2') }, git: fakeGit, lookup: real });
    try {
      const site = join(root, 'site');
      const sid = (await (await fetch(`${app2.url}/api/sites`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: site, name: 'S2' }) })).json()).id;
      const base = `${app2.url}/api/sites/${sid}`;
      const cat = await (await fetch(`${base}/catalogs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'B', template: 'books' }) })).json();
      const forged = await fetch(`${base}/catalogs/${cat.id}/lookup/cover/openlibrary/${encodeURIComponent('https://evil.example/x.png')}`);
      assert.equal(forged.status, 410);
      assert.deepEqual(await forged.json(), { error: 'Look it up again; that result has expired.' });
      assert.equal(fetched.length, 0, 'nothing was fetched for a forged id');
      const found = await fetch(`${base}/catalogs/${cat.id}/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '9780441172719' }) });
      const text = await found.text();
      assert.equal(found.status, 200, text);
      assert.ok(!/coverUrl|covers\.openlibrary/.test(text), 'the remote cover URL never reaches the screen');
      assert.ok(JSON.parse(text).matches.length);
    } finally { await app2.close(); }
  });

  it('without a lookup service the routes say so', async () => {
    const app3 = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config3') }, git: fakeGit });
    // The real service is created by default, so ask for the 503 through a catalog route set mounted without one.
    await app3.close();
    const { mountCatalogRoutes } = await import('../../src/app/catalog-routes.js');
    const routes = [];
    mountCatalogRoutes({ add: (m, p, h) => routes.push({ m, p, h }) }, '/x', { db: null });
    const route = routes.find((r) => r.m === 'POST' && r.p.endsWith('/lookup'));
    let out;
    await route.h({ params: { id: 'a' }, headers: {} }, { headersSent: false, writeHead(s) { out = { s }; }, end(b) { out.b = JSON.parse(b); } });
    assert.equal(out.s, 503);
    assert.deepEqual(out.b, { error: 'Lookups are not available.' });
  });

  it('a lookup is not a queued write; other collection writes still are', () => {
    assert.equal(isQueuedWrite('POST', '/api/sites/x/catalogs/y/lookup'), false);
    assert.equal(isQueuedWrite('POST', '/api/sites/x/catalogs/y/items'), true);
    assert.equal(isQueuedWrite('POST', '/api/sites/x/catalogs/y/import'), true);
  });

  it('a phone may do exactly the two lookup requests', () => {
    assert.equal(phoneMayAsk('POST', '/catalogs/c1/lookup'), true);
    assert.equal(phoneMayAsk('GET', '/catalogs/c1/lookup/cover/openlibrary/OL1M'), true);
    assert.equal(phoneMayAsk('GET', '/catalogs/c1/lookup'), false);
    assert.equal(phoneMayAsk('PUT', '/catalogs/c1/lookup'), false);
    assert.equal(phoneMayAsk('POST', '/catalogs/c1/lookup/cover/a/b'), false);
    assert.equal(phoneMayAsk('POST', '/catalogs/c1/import'), false);
  });

  it('validateDesign accepts books, games, off or nothing, and refuses the rest', () => {
    const base = { fields: [], lists: [] };
    for (const lookup of ['books', 'games', 'off', undefined]) assert.deepEqual(validateDesign({ ...base, lookup }), []);
    assert.deepEqual(validateDesign({ ...base, lookup: 'music' }), ['Look up items as must be Books, Games or Off']);
  });
});
