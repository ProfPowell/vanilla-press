import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gameByUpc } from '../../src/lookup/upcitemdb.js';
import { cleanProductName } from '../../src/lookup/game-names.js';
import { createIgdb, igdbCredentials } from '../../src/lookup/igdb.js';
import { LookupError } from '../../src/lookup/http.js';

const fx = (n) => readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url), 'utf8');

function routed(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), init });
    const r = routes(String(url), init, calls.length);
    const [body, status = 200] = Array.isArray(r) ? r : [r];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  f.calls = calls;
  return f;
}

test('gameByUpc maps the recorded answer', async () => {
  const f = routed(() => fx('upc-ok.json'));
  const out = await gameByUpc('045496830434', { fetch: f });
  assert.equal(f.calls[0].url, 'https://api.upcitemdb.com/prod/trial/lookup?upc=045496830434');
  assert.equal(out.name, JSON.parse(fx('upc-ok.json')).items[0].title);
  assert.equal(out.imageUrl, null);
});

test('gameByUpc returns the first image when there is one', async () => {
  const f = routed(() => ({ code: 'OK', items: [{ title: 'Super Mario Bros 3 - Nintendo NES', images: ['https://x.test/a.jpg', 'https://x.test/b.jpg'] }] }));
  assert.deepEqual(await gameByUpc('045496830434', { fetch: f }), { name: 'Super Mario Bros 3 - Nintendo NES', imageUrl: 'https://x.test/a.jpg' });
});

test('gameByUpc passes a 13-digit code as given', async () => {
  const f = routed(() => ({ code: 'OK', items: [] }));
  assert.equal(await gameByUpc('0045496830434', { fetch: f }), null);
  assert.match(f.calls[0].url, /upc=0045496830434$/);
});

test('gameByUpc: no items is null; bad code is null without a call', async () => {
  assert.equal(await gameByUpc('045496830434', { fetch: routed(() => ({ code: 'OK', total: 0, items: [] })) }), null);
  assert.equal(await gameByUpc('045496830434', { fetch: routed(() => ['{}', 404]) }), null);
  const f = routed(() => ({}));
  assert.equal(await gameByUpc('12345', { fetch: f }), null);
  assert.equal(f.calls.length, 0);
});

const LIMIT = 'The free barcode lookup has run out for today; search by title instead.';
test('gameByUpc: EXCEED_LIMIT body, TOO_FAST body and HTTP 429 say the lookup ran out', async () => {
  for (const f of [
    routed(() => fx('upc-limit.json')),
    routed(() => [fx('upc-limit.json'), 429]),
  ]) {
    await assert.rejects(gameByUpc('045496830434', { fetch: f }), (e) => e instanceof LookupError && e.message === LIMIT);
  }
});

test('gameByUpc: TOO_FAST says to wait a minute; the daily limit keeps its message', async () => {
  const busy = 'The barcode lookup is busy; wait a minute and scan again.';
  await assert.rejects(gameByUpc('045496830434', { fetch: routed(() => ({ code: 'TOO_FAST', message: 'slow' })) }), (e) => e instanceof LookupError && e.message === busy);
});

test('gameByUpc: other failures keep the source message', async () => {
  await assert.rejects(gameByUpc('045496830434', { fetch: routed(() => ['x', 500]) }), /The barcode lookup had a problem \(500\)/);
});

test('cleanProductName strips the system, condition and edition notes', () => {
  assert.deepEqual(cleanProductName('Super Mario Bros 3 - Nintendo NES (Renewed)'), { query: 'Super Mario Bros 3', system: 'NES' });
  assert.deepEqual(cleanProductName('Halo 3 Xbox 360 [Platinum Hits]'), { query: 'Halo 3', system: 'Xbox 360' });
  assert.deepEqual(cleanProductName('Tetris'), { query: 'Tetris', system: null });
  assert.deepEqual(cleanProductName('  Metroid - Game Boy Advance '), { query: 'Metroid', system: 'Game Boy Advance' });
});

// ---- IGDB ----
const creds = () => ({ clientId: 'cid', clientSecret: 'SECRET-xyz' });
function igdbFetch({ search = fx('igdb-zelda.json'), calls } = {}) {
  const f = routed((url) => (url.startsWith('https://id.twitch.tv/') ? fx('igdb-token.json') : search));
  return f;
}
const tokenCalls = (f) => f.calls.filter((c) => c.url.startsWith('https://id.twitch.tv/'));
const gameCalls = (f) => f.calls.filter((c) => c.url.startsWith('https://api.igdb.com/'));

test('igdb search sends the query and maps matches', async () => {
  const f = igdbFetch();
  const igdb = createIgdb({ fetch: f, credentials: creds });
  const [m, m2] = await igdb.search('zelda');
  const call = gameCalls(f)[0];
  assert.equal(call.url, 'https://api.igdb.com/v4/games');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['Client-ID'], 'cid');
  assert.equal(call.init.headers.Authorization, 'Bearer tok123');
  assert.ok(call.init.body.includes('search "zelda";'));
  assert.ok(call.init.body.includes('fields name,first_release_date,platforms.name,platforms.abbreviation,genres.name,involved_companies.company.name,involved_companies.publisher,involved_companies.developer,cover.image_id,slug;'));
  assert.ok(call.init.body.includes('limit 10;'));
  const tok = tokenCalls(f)[0];
  assert.equal(tok.init.method, 'POST');
  assert.ok(tok.url.startsWith('https://id.twitch.tv/oauth2/token'));
  assert.equal(tok.url, 'https://id.twitch.tv/oauth2/token');
  assert.ok(tok.init.body.includes('grant_type=client_credentials'));

  assert.equal(m.source, 'igdb');
  assert.equal(m.id, '1022');
  assert.equal(m.title, 'The Legend of Zelda');
  assert.equal(m.fields.Year, 1986);
  assert.equal(m.fields.Publisher, 'Nintendo');
  assert.equal(m.fields.Developer, 'Nintendo EAD');
  assert.deepEqual(m.lists.System, ['Nintendo Entertainment System', 'NES', 'Family Computer Disk System', 'FDS']);
  assert.deepEqual(m.lists.Genre, ['Adventure']);
  assert.equal(m.coverUrl, 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1abc.jpg');
  assert.equal(m.credit.site, 'IGDB');
  assert.ok(m.line.includes('1986'));
  assert.equal(m2.coverUrl, null);
  assert.equal(m2.fields.Year, undefined);
});

test('quotes and semicolons in a title are escaped for IGDB', async () => {
  const f = igdbFetch({ search: '[]' });
  await createIgdb({ fetch: f, credentials: creds }).search('Tom "Clancy\'s"; x');
  assert.ok(gameCalls(f)[0].init.body.includes('search "Tom \\"Clancy\'s\\"; x";'));
});

test('a system adds a where clause', async () => {
  const f = igdbFetch({ search: '[]' });
  await createIgdb({ fetch: f, credentials: creds }).search('zelda', { system: 'NES' });
  assert.ok(gameCalls(f)[0].init.body.includes('where platforms.abbreviation = "NES" | platforms.name ~ *"NES"*;'));
});

test('the token is fetched once, and again after it expires', async () => {
  let t = 1_000_000;
  const f = igdbFetch({ search: '[]' });
  const igdb = createIgdb({ fetch: f, credentials: creds, now: () => t });
  await igdb.search('a');
  await igdb.search('b');
  assert.equal(tokenCalls(f).length, 1);
  t += 5_000_000 * 1000 - 59_000; // inside the last 60 s
  await igdb.search('c');
  assert.equal(tokenCalls(f).length, 2);
});

test('a 401 drops the token and retries once', async () => {
  let games = 0;
  const f = routed((url) => {
    if (url.startsWith('https://id.twitch.tv/')) return fx('igdb-token.json');
    return ++games === 1 ? ['no', 401] : fx('igdb-zelda.json');
  });
  const out = await createIgdb({ fetch: f, credentials: creds }).search('zelda');
  assert.equal(out.length, 2);
  assert.equal(tokenCalls(f).length, 2);
  const always = routed((url) => (url.startsWith('https://id.twitch.tv/') ? fx('igdb-token.json') : ['no', 401]));
  await assert.rejects(createIgdb({ fetch: always, credentials: creds }).search('zelda'), LookupError);
  assert.equal(gameCalls(always).length, 2);
});

test('no credentials is a plain message and no call', async () => {
  const f = igdbFetch();
  await assert.rejects(createIgdb({ fetch: f, credentials: () => null }).search('zelda'),
    (e) => e instanceof LookupError && e.message === 'Add a game database (IGDB) key on the Services screen to search games by title.');
  assert.equal(f.calls.length, 0);
});

test('no message contains the secret or the token', async () => {
  const cases = [
    routed(() => ['bad', 401]),
    routed(() => ['<html>', 200]),
    routed(() => ['x', 500]),
    async () => { throw new Error('boom SECRET-xyz tok123'); },
    routed((url) => (url.startsWith('https://id.twitch.tv/') ? ['{"status":400,"message":"invalid client secret"}', 400] : [])),
    routed((url) => (url.startsWith('https://id.twitch.tv/') ? fx('igdb-token.json') : ['{"x":1}', 200])),
    routed((url) => (url.startsWith('https://id.twitch.tv/') ? fx('igdb-token.json') : ['oops', 500])),
  ];
  for (const f of cases) {
    let msg = null;
    try { await createIgdb({ fetch: f, credentials: creds }).search('zelda'); } catch (e) { msg = e.message; assert.ok(e instanceof LookupError); }
    if (msg !== null) assert.ok(!msg.includes('SECRET-xyz') && !msg.includes('tok123') && !msg.includes('cid'), msg);
  }
});

test('igdbCredentials splits the stored key', () => {
  assert.deepEqual(igdbCredentials('id\nsecret'), { clientId: 'id', clientSecret: 'secret' });
  assert.equal(igdbCredentials(null), null);
  assert.equal(igdbCredentials('onlyone'), null);
  assert.equal(igdbCredentials('id\n'), null);
});

test('a refused game database key is named plainly', async () => {
  for (const status of [400, 401, 403]) {
    const f = routed((url) => (url.startsWith('https://id.twitch.tv/') ? ['{"message":"invalid client"}', status] : []));
    await assert.rejects(createIgdb({ fetch: f, credentials: creds }).search('zelda'),
      (e) => e instanceof LookupError && e.message === 'The game database key on the Services screen was refused; check the Client ID and Client Secret.', String(status));
  }
});

test('game database messages use the plain name', async () => {
  const f = routed((url) => (url.startsWith('https://id.twitch.tv/') ? fx('igdb-token.json') : ['x', 500]));
  await assert.rejects(createIgdb({ fetch: f, credentials: creds }).search('zelda'), (e) => /^The game database had a problem \(500\)/.test(e.message));
});
