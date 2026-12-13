import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLookup } from '../../src/lookup/index.js';
import { LookupError } from '../../src/lookup/http.js';
import { updateService } from '../../src/services/store.js';

const fx = (n) => readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url), 'utf8');
const img = (n) => new Uint8Array(readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url)));
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));

function setup({ igdbKey = true, routes = {}, now, hosts = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vp-lookup-'));
  const env = { VP_CONFIG_DIR: dir };
  if (igdbKey) updateService('igdb', { key: 'cid\nSECRET-xyz' }, env);
  const calls = [];
  const fetch = async (url, init) => {
    url = String(url);
    calls.push(url);
    for (const [prefix, r] of Object.entries(routes)) {
      if (url.startsWith(prefix)) return typeof r === 'function' ? r(url, init) : new Response(r);
    }
    if (url.startsWith('https://id.twitch.tv/')) return new Response(fx('igdb-token.json'));
    if (url.startsWith('https://api.igdb.com/')) return new Response(fx('igdb-zelda.json'));
    if (url.startsWith('https://api.upcitemdb.com/')) return new Response(fx('upc-ok.json'));
    if (url.includes('/api/books')) return new Response(fx('ol-books-isbn.json'));
    if (url.includes('/search.json')) return new Response(fx('ol-search-hobbit.json'));
    return new Response('nope', { status: 404 });
  };
  const clock = { t: 1_000_000 };
  const lookupHost = async (h) => [{ address: hosts[h] ?? '93.184.216.34' }];
  const lookup = createLookup({ env, fetch, lookupHost, now: now ?? (() => clock.t), timeoutMs: 8000 });
  return { lookup, calls, clock, env, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('books: an ISBN looks up the book, and public matches hide the cover URL', async () => {
  const s = setup();
  const { matches, note } = await s.lookup.find('books', { query: '978-0-261-10334-4' });
  assert.equal(note, undefined);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].source, 'openlibrary');
  assert.equal(matches[0].hasCover, true);
  assert.equal('coverUrl' in matches[0], false);
  s.done();
});

test('books: a title searches; a 12-digit barcode has no book', async () => {
  const s = setup();
  const t = await s.lookup.find('books', { query: 'the hobbit' });
  assert.ok(t.matches.length > 0);
  assert.ok(s.calls.some((u) => u.includes('/search.json')));
  const n = s.calls.length;
  const u = await s.lookup.find('books', { query: '045496830434' });
  assert.deepEqual(u, { matches: [], note: 'No book has that barcode; try the ISBN (it starts 978 or 979).' });
  assert.equal(s.calls.length, n);
  s.done();
});

test('games: a barcode goes through UPCitemdb then IGDB with the system', async () => {
  const s = setup();
  const { matches, note } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(note, undefined);
  assert.equal(matches[0].source, 'igdb');
  assert.ok(s.calls.some((u) => u.startsWith('https://api.upcitemdb.com/')));
  s.done();
});

test('games: a barcode with no IGDB key gives the UPCitemdb match and a note', async () => {
  const s = setup({ igdbKey: false, routes: { 'https://api.upcitemdb.com/': JSON.stringify({ code: 'OK', items: [{ title: 'Earthbound - Super Nintendo', images: ['https://img.test/c.png'] }] }) } });
  const { matches, note } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(note, 'Add a game database (IGDB) key on the Services screen for system, genre, publisher and year.');
  assert.equal(matches.length, 1);
  const m = matches[0];
  assert.equal(m.source, 'upcitemdb');
  assert.equal(m.id, '045496830434');
  assert.equal(m.title, 'Earthbound - Super Nintendo');
  assert.equal(m.line, 'Super Nintendo');
  assert.deepEqual(m.fields, {});
  assert.deepEqual(m.lists, {});
  assert.equal(m.hasCover, true);
  assert.deepEqual(m.credit, { name: 'Earthbound - Super Nintendo', site: 'UPCitemdb', siteUrl: 'https://www.upcitemdb.com', url: 'https://www.upcitemdb.com/upc/045496830434' });
  s.done();
});

test('games: key present but IGDB finds nothing gives the UPCitemdb match without a note', async () => {
  const s = setup({ routes: { 'https://api.igdb.com/': '[]' } });
  const { matches, note } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(note, undefined);
  assert.equal(matches[0].source, 'upcitemdb');
  assert.equal(matches[0].hasCover, false);
  s.done();
});

test('games: nothing from UPCitemdb either', async () => {
  const s = setup({ routes: { 'https://api.upcitemdb.com/': JSON.stringify({ code: 'OK', items: [] }) } });
  assert.deepEqual(await s.lookup.find('games', { query: '045496830434' }), { matches: [], note: 'Nothing found for that barcode; try the title.' });
  s.done();
});

test('games: the daily limit propagates; a title without a key propagates IGDB\'s message', async () => {
  const s = setup({ routes: { 'https://api.upcitemdb.com/': fx('upc-limit.json') } });
  await assert.rejects(s.lookup.find('games', { query: '045496830434' }), /run out for today/);
  s.done();
  const k = setup({ igdbKey: false });
  await assert.rejects(k.lookup.find('games', { query: 'zelda' }), /Add a game database \(IGDB\) key on the Services screen to search games by title/);
  k.done();
});

test('games: a title searches IGDB; an ISBN is treated as a barcode', async () => {
  const s = setup();
  const t = await s.lookup.find('games', { query: 'zelda' });
  assert.equal(t.matches[0].source, 'igdb');
  assert.ok(!s.calls.some((u) => u.startsWith('https://api.upcitemdb.com/')));
  await s.lookup.find('games', { query: '9780261103344' });
  assert.ok(s.calls.some((u) => u.includes('upc=9780261103344')));
  s.done();
});

test('find: input rules', async () => {
  const s = setup();
  const msg = 'Type an ISBN, barcode or title, or scan a barcode.';
  await assert.rejects(s.lookup.find('books', {}), (e) => e instanceof LookupError && e.message === msg);
  await assert.rejects(s.lookup.find('books', { query: 'x', image: new Uint8Array(1) }), (e) => e.message === msg);
  await assert.rejects(s.lookup.find('books', { query: '9780261103345' }), (e) => e instanceof LookupError && /check digit/.test(e.message));
  s.done();
});

test('find: a photo is read for its barcode; an unreadable photo says so', async () => {
  const s = setup();
  const r = await s.lookup.find('books', { image: img('isbn-9780261103344.jpg') });
  assert.equal(r.matches[0].source, 'openlibrary');
  await assert.rejects(s.lookup.find('books', { image: img('no-barcode.jpg') }), (e) => e instanceof LookupError && e.message === "Couldn't read a barcode in that photo. Try again closer, in good light, or type the number.");
  const g = await s.lookup.find('games', { image: img('upc-045496830434.jpg') });
  assert.ok(g.matches.length > 0);
  s.done();
});

test('a source answering garbage or timing out gives its message', async () => {
  const s = setup({ routes: { 'https://openlibrary.org/': '<html>oops</html>' } });
  await assert.rejects(s.lookup.find('books', { query: '9780261103344' }), (e) => e instanceof LookupError && /^Open Library sent something unexpected/.test(e.message));
  s.done();
  const dir = mkdtempSync(join(tmpdir(), 'vp-lookup-'));
  const hang = createLookup({ env: { VP_CONFIG_DIR: dir }, fetch: () => new Promise(() => {}), timeoutMs: 50 });
  const t0 = Date.now();
  await assert.rejects(hang.find('books', { query: 'hobbit' }), (e) => e instanceof LookupError && /^Open Library didn't answer/.test(e.message));
  assert.ok(Date.now() - t0 < 2000);
  rmSync(dir, { recursive: true, force: true });
});

test('a repeated query hits the cache; it expires after 30 minutes', async () => {
  const s = setup();
  await s.lookup.find('books', { query: 'The  Hobbit' });
  const n = s.calls.length;
  await s.lookup.find('books', { query: ' the hobbit ' });
  assert.equal(s.calls.length, n);
  s.clock.t += 31 * 60_000;
  await s.lookup.find('books', { query: 'the hobbit' });
  assert.equal(s.calls.length, n + 1);
  s.done();
});

test('cover(): bytes, type from the file, credit; only for a match this lookup produced', async () => {
  const s = setup({ routes: { 'https://covers.openlibrary.org/': () => new Response(PNG, { headers: { 'content-type': 'text/html' } }) } });
  const { matches } = await s.lookup.find('books', { query: '9780261103344' });
  const c = await s.lookup.cover(matches[0].source, matches[0].id);
  assert.equal(c.type, 'image/png');
  assert.deepEqual([...c.bytes], [...PNG]);
  assert.equal(c.credit.site, 'Open Library');
  assert.deepEqual(await s.lookup.cover('openlibrary', 'forged'), { expired: true });
  assert.deepEqual(await s.lookup.cover('nope', 'x'), { expired: true });
  s.clock.t += 31 * 60_000;
  assert.deepEqual(await s.lookup.cover(matches[0].source, matches[0].id), { expired: true });
  s.done();
});

test('cover(): not an image, or too big, is null', async () => {
  const s = setup({ routes: { 'https://covers.openlibrary.org/': '<html>not an image</html>' } });
  const { matches } = await s.lookup.find('books', { query: '9780261103344' });
  assert.equal(await s.lookup.cover(matches[0].source, matches[0].id), null);
  s.done();
  const big = setup({ routes: { 'https://covers.openlibrary.org/': () => new Response(new Uint8Array(26_214_401)) } });
  const r = await big.lookup.find('books', { query: '9780261103344' });
  assert.equal(await big.lookup.cover(r.matches[0].source, r.matches[0].id), null);
  big.done();
});

// ---- cover safety ----
const upcRoute = (img) => ({ 'https://api.upcitemdb.com/': JSON.stringify({ code: 'OK', items: [{ title: 'Earthbound - Super Nintendo', images: [img] }] }) });
async function coverFor(s, query = '045496830434') {
  const { matches } = await s.lookup.find('games', { query });
  return s.lookup.cover(matches[0].source, matches[0].id);
}
const noIgdb = { igdbKey: false };

test('cover(): an http URL is refused without a request', async () => {
  const s = setup({ ...noIgdb, routes: upcRoute('http://img.test/c.png') });
  assert.equal(await coverFor(s), null);
  assert.ok(!s.calls.some((u) => u.startsWith('http://img.test')));
  s.done();
});

test('cover(): a host resolving to a private address is refused', async () => {
  for (const addr of ['127.0.0.1', '192.168.1.5', '::1', '10.0.0.2', '169.254.169.254', '100.64.0.1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) {
    const s = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': () => new Response(PNG) }, hosts: { 'img.test': addr } });
    assert.equal(await coverFor(s), null, addr);
    assert.ok(!s.calls.some((u) => u.startsWith('https://img.test')), addr);
    s.done();
  }
});

test('cover(): a literal private IP host is refused; a public one is fine', async () => {
  const s = setup({ ...noIgdb, routes: upcRoute('https://192.168.1.5/c.png') });
  assert.equal(await coverFor(s), null);
  s.done();
  const ok = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': () => new Response(PNG) } });
  assert.equal((await coverFor(ok)).type, 'image/png');
  ok.done();
});

test('cover(): a redirect to a private host is refused; a safe redirect is followed', async () => {
  const redirect = (to) => () => new Response(null, { status: 302, headers: { location: to } });
  const s = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': redirect('https://internal.test/x.png'), 'https://internal.test/': () => new Response(PNG) }, hosts: { 'internal.test': '192.168.1.5' } });
  assert.equal(await coverFor(s), null);
  assert.ok(!s.calls.some((u) => u.startsWith('https://internal.test')));
  s.done();
  const http = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': redirect('http://other.test/x.png') } });
  assert.equal(await coverFor(http), null);
  http.done();
  const good = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': redirect('https://cdn.test/x.png'), 'https://cdn.test/': () => new Response(PNG) } });
  assert.equal((await coverFor(good)).type, 'image/png');
  good.done();
});

test('cover(): more than 3 redirects is refused', async () => {
  let n = 0;
  const s = setup({ ...noIgdb, routes: { ...upcRoute('https://img.test/c.png'), 'https://img.test/': () => new Response(null, { status: 302, headers: { location: `https://img.test/${++n}.png` } }) } });
  assert.equal(await coverFor(s), null);
  assert.equal(n, 4);
  s.done();
});

test('cover(): an SVG body is refused', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>';
  const s = setup({ routes: { 'https://covers.openlibrary.org/': () => new Response(svg, { headers: { 'content-type': 'image/png' } }) } });
  const { matches } = await s.lookup.find('books', { query: '9780261103344' });
  assert.equal(await s.lookup.cover(matches[0].source, matches[0].id), null);
  s.done();
});

test('getBytes stops reading once the limit is passed', async () => {
  const { getBytes } = await import('../../src/lookup/http.js');
  let pulled = 0;
  const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(100)); } });
  const f = async () => new Response(body, { status: 200 });
  assert.equal(await getBytes('https://x.test/a', { fetch: f, maxBytes: 250 }), null);
  assert.ok(pulled <= 5, `pulled ${pulled}`);
});

test('public matches are copies: changing one does not change the cache', async () => {
  const s = setup();
  const a = await s.lookup.find('books', { query: '9780261103344' });
  a.matches[0].title = 'Changed';
  a.matches[0].credit.name = 'Changed';
  const b = await s.lookup.find('books', { query: '9780261103344' });
  assert.notEqual(b.matches[0].title, 'Changed');
  assert.notEqual(b.matches[0].credit.name, 'Changed');
  s.done();
});

test('games: IGDB failing on a barcode falls back to the UPCitemdb match', async () => {
  const s = setup({ routes: { 'https://api.igdb.com/': () => new Response('x', { status: 500 }) } });
  const { matches, note } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(matches[0].source, 'upcitemdb');
  assert.equal(note, undefined);
  s.done();
});

// ---- final review fixes ----
const off = (s, id) => updateService(id, { enabled: false }, s.env);
const heic = () => { const b = new Uint8Array(32); b.set([0, 0, 0, 24], 0); b.set(Buffer.from('ftypheic'), 4); return b; };

test('a service turned off on the Services screen is not called', async () => {
  const b = setup(); off(b, 'openlibrary');
  await assert.rejects(b.lookup.find('books', { query: '9780261103344' }), (e) => e instanceof LookupError && e.kind === 'input' && e.message === 'Open Library is turned off on the Services screen.');
  await assert.rejects(b.lookup.find('books', { query: 'hobbit' }), /Open Library is turned off/);
  assert.equal(b.calls.length, 0);
  b.done();
  const u = setup(); off(u, 'upcitemdb');
  await assert.rejects(u.lookup.find('games', { query: '045496830434' }), (e) => e.kind === 'input' && e.message === 'The barcode lookup is turned off on the Services screen.');
  assert.equal(u.calls.length, 0);
  u.done();
});

test('games: the game database turned off acts like no key for a barcode, and says so for a title', async () => {
  const s = setup(); off(s, 'igdb');
  const { matches, note } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(matches[0].source, 'upcitemdb');
  assert.equal(note, 'Turn on the game database on the Services screen for system, genre, publisher and year.');
  assert.ok(!s.calls.some((u) => u.includes('igdb.com') || u.includes('twitch')));
  await assert.rejects(s.lookup.find('games', { query: 'zelda' }), (e) => e.kind === 'input' && e.message === 'The game database is turned off on the Services screen.');
  s.done();
});

test('a HEIC photo says so instead of "try again closer"', async () => {
  const s = setup();
  await assert.rejects(s.lookup.find('books', { image: heic() }), (e) => e instanceof LookupError && e.kind === 'input'
    && e.message === "That photo is in HEIC, which can't be read here. On the phone use Scan barcode; on the Mac, export the photo as JPEG first.");
  s.done();
});

test('a barcode-lookup image that is not https is not offered as a cover', async () => {
  const s = setup({ igdbKey: false, routes: upcRoute('http://img.test/c.png') });
  const { matches } = await s.lookup.find('games', { query: '045496830434' });
  assert.equal(matches[0].hasCover, false);
  s.done();
});

test('cover(): a known match whose cover cannot be fetched is null, not expired', async () => {
  const s = setup({ routes: { 'https://covers.openlibrary.org/': () => new Response('nope', { status: 404 }) } });
  const { matches } = await s.lookup.find('books', { query: '9780261103344' });
  assert.equal(await s.lookup.cover(matches[0].source, matches[0].id), null);
  s.done();
});

test('games: a typed title naming a system is searched with that system, then without', async () => {
  const igdbBodies = [];
  const s = setup({ routes: { 'https://api.igdb.com/': (u, init) => { igdbBodies.push(init.body); return new Response(igdbBodies.length === 1 ? '[]' : fx('igdb-zelda.json')); } } });
  const r = await s.lookup.find('games', { query: 'Zelda NES' });
  assert.match(igdbBodies[0], /search "Zelda";/);
  assert.match(igdbBodies[0], /where platforms\.abbreviation = "NES"/);
  assert.equal(igdbBodies.length, 2);
  assert.match(igdbBodies[1], /search "Zelda NES";/);
  assert.ok(!/where/.test(igdbBodies[1]));
  assert.ok(r.matches.length);
  s.done();
});

test('games: a system-narrowed title search that finds something is not repeated', async () => {
  const bodies = [];
  const s = setup({ routes: { 'https://api.igdb.com/': (u, init) => { bodies.push(init.body); return new Response(fx('igdb-zelda.json')); } } });
  await s.lookup.find('games', { query: 'Zelda NES' });
  assert.equal(bodies.length, 1);
  s.done();
});

