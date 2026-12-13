import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { startApp } from '../../src/app/server.js';
import {
  createPhoneStore, createPairing, checkPhoneRequest, phoneMayAsk, phoneAddresses, CODE_TTL_MS, COOKIE,
} from '../../src/app/phone.js';

const fakeGit = {
  cloneRepo: async () => {},
  changedFiles: async () => [],
  pullFastForward: async () => ({}),
  gitStatus: async () => ({ isRepo: false }),
};

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A raw request, so tests can set Host, Origin and Cookie as a phone would. */
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('phone store', () => {
  it('keeps only a hash of a phone’s key, finds the phone by its key, and forgets it when removed', () => {
    const root = mkdtempSync(join(tmpdir(), 'vp-phone-store-'));
    try {
      const env = { VP_CONFIG_DIR: root };
      const store = createPhoneStore({ env });
      assert.equal(store.enabled, false);
      const { device, key } = store.addDevice('  Tom’s iPhone  ');
      assert.equal(device.name, 'Tom’s iPhone');
      const onDisk = readFileSync(join(root, 'phone.json'), 'utf8');
      assert.ok(!onDisk.includes(key), 'the key itself is never written');
      assert.equal(createPhoneStore({ env }).deviceForKey(key)?.id, device.id);
      assert.equal(store.deviceForKey('wrong'), null);
      assert.equal(store.deviceForKey(null), null);
      assert.equal(store.removeDevice(device.id), true);
      assert.equal(store.deviceForKey(key), null);
      assert.equal(store.removeDevice(device.id), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a damaged phone.json means off with no phones', () => {
    const root = mkdtempSync(join(tmpdir(), 'vp-phone-store-'));
    try {
      writeFileSync(join(root, 'phone.json'), '{ not json');
      const store = createPhoneStore({ env: { VP_CONFIG_DIR: root } });
      assert.equal(store.enabled, false);
      assert.deepEqual(store.devices(), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('pairing codes', () => {
  it('a code works once', () => {
    const p = createPairing();
    const { code } = p.issue();
    assert.match(code, /^\d{6}$/);
    assert.equal(p.redeem(code), true);
    assert.equal(p.redeem(code), false);
  });

  it('a new code replaces the old one', () => {
    const p = createPairing();
    const first = p.issue().code;
    let second = p.issue().code;
    while (second === first) second = p.issue().code;
    assert.equal(p.redeem(first), false);
    assert.equal(p.redeem(second), true);
  });

  it('a code expires after ten minutes', () => {
    let t = 1_000;
    const p = createPairing({ now: () => t });
    const { code } = p.issue();
    t += CODE_TTL_MS + 1;
    assert.equal(p.redeem(code), false);
  });

  it('five wrong tries use the code up', () => {
    const p = createPairing();
    const { code } = p.issue();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal(p.redeem(wrong), false);
    assert.equal(p.redeem(code), false);
  });

  it('nothing redeems with no code issued, or after cancel', () => {
    const p = createPairing();
    assert.equal(p.redeem('123456'), false);
    const { code } = p.issue();
    p.cancel();
    assert.equal(p.redeem(code), false);
  });
});

describe('phone request checks', () => {
  const req = (host, { method = 'GET', origin, site } = {}) => ({
    method, url: '/phone/api/me',
    headers: { host, ...(origin ? { origin } : {}), ...(site ? { 'sec-fetch-site': site } : {}) },
  });

  it('takes an IP address, a .local name or localhost on its own port', () => {
    assert.equal(checkPhoneRequest(req('192.168.1.20:3019'), 3019), true);
    assert.equal(checkPhoneRequest(req('TAP-M4.local:3019'), 3019), true);
    assert.equal(checkPhoneRequest(req('localhost:3019'), 3019), true);
    assert.equal(checkPhoneRequest(req('[fe80::1]:3019'), 3019), true);
  });

  it('refuses another name (DNS rebinding), another port and no port', () => {
    assert.equal(checkPhoneRequest(req('evil.example:3019'), 3019), false);
    assert.equal(checkPhoneRequest(req('192.168.1.20:3017'), 3019), false);
    assert.equal(checkPhoneRequest(req('192.168.1.20'), 3019), false);
    assert.equal(checkPhoneRequest(req(''), 3019), false);
  });

  it('a write must come from its own origin; cross-site requests are refused', () => {
    const host = '192.168.1.20:3019';
    assert.equal(checkPhoneRequest(req(host, { method: 'POST', origin: `http://${host}` }), 3019), true);
    assert.equal(checkPhoneRequest(req(host, { method: 'POST', origin: 'http://evil.example' }), 3019), false);
    assert.equal(checkPhoneRequest(req(host, { method: 'PUT', origin: 'http://TAP-M4.local:3019' }), 3019), false);
    assert.equal(checkPhoneRequest(req(host, { site: 'cross-site' }), 3019), false);
  });
});

describe('what a phone may ask', () => {
  it('reads collections and items, adds and edits items, adds choices and uploads photos', () => {
    for (const [m, p] of [
      ['GET', '/catalogs'], ['GET', '/catalogs/templates'], ['GET', '/catalogs/cat_1'], ['GET', '/catalogs/cat_1/items'],
      ['GET', '/catalogs/cat_1/items/item_1'], ['POST', '/catalogs/cat_1/items'], ['PUT', '/catalogs/cat_1/items/item_1'],
      ['POST', '/catalogs/cat_1/choices'], ['POST', '/media'],
    ]) assert.equal(phoneMayAsk(m, p), true, `${m} ${p}`);
  });

  it('never publishes, deletes, changes a design, imports or exports, or reaches posts, media lists, git or settings', () => {
    for (const [m, p] of [
      ['POST', '/catalogs'], ['PUT', '/catalogs/cat_1'], ['DELETE', '/catalogs/cat_1'],
      ['DELETE', '/catalogs/cat_1/items/item_1'], ['POST', '/catalogs/cat_1/publish'],
      ['POST', '/catalogs/cat_1/publish-drafts'], ['POST', '/catalogs/cat_1/items/item_1/publish'],
      ['POST', '/catalogs/cat_1/items/item_1/unpublish'], ['PUT', '/catalogs/cat_1/choices/c_1'],
      ['DELETE', '/catalogs/cat_1/choices/c_1'], ['GET', '/documents'], ['GET', '/media'],
      ['DELETE', '/media/a.png'], ['POST', '/backup'], ['PUT', '/components/x'], ['GET', '/catalogs/cat_1/items/item_1/x'],
      ['GET', '/catalogs/cat_1/export.csv'], ['POST', '/catalogs/cat_1/import'], ['POST', '/catalogs/cat_1/import/preview'],
    ]) assert.equal(phoneMayAsk(m, p), false, `${m} ${p}`);
  });
});

describe('phone addresses', () => {
  it('the .local name first, then home-network IPv4 addresses, without VPN tunnels or loopback', () => {
    const interfaces = {
      lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
      en0: [{ family: 'IPv4', address: '192.168.1.20', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
      utun4: [{ family: 'IPv4', address: '100.117.1.2', internal: false }],
    };
    assert.deepEqual(phoneAddresses(3019, { interfaces, name: 'TAP-M4.local' }),
      ['http://TAP-M4.local:3019', 'http://192.168.1.20:3019']);
    assert.deepEqual(phoneAddresses(3019, { interfaces, name: null }), ['http://192.168.1.20:3019']);
  });
});

const lookedUp = [];
const phoneLookup = {
  async find(kind, input) { lookedUp.push({ kind, input }); return { matches: [{ source: 'igdb', id: '7', title: 'Zelda', line: 'NES', hasCover: true, fields: {}, lists: {}, credit: {} }] }; },
  async cover(source, id) { return source === 'igdb' && id === '7' ? { bytes: new Uint8Array(PNG), type: 'image/png', credit: {} } : { expired: true }; },
};

describe('phone capture end to end', () => {
  let root, app, siteId, catalogId, phonePort, cookie;
  const env = () => ({ VP_CONFIG_DIR: join(root, 'config') });
  const start = () => startApp({
    port: 0, env: env(), git: fakeGit, lookup: phoneLookup,
    phone: { host: '127.0.0.1', addresses: (port) => [`http://127.0.0.1:${port}`] },
  });
  const mac = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(`${app.url}${path}`, {
      method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: await res.json() };
  };
  const phoneJson = (path, { method = 'GET', body, headers = {} } = {}) => raw(phonePort, path, {
    method,
    headers: {
      origin: `http://127.0.0.1:${phonePort}`, ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-phone-e2e-'));
    const site = join(root, 'site');
    mkdirSync(join(site, 'src', 'media'), { recursive: true });
    writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'site', devDependencies: { 'cook-ssg': '^2.4.0' } }));
    app = await start();
    siteId = (await mac('/api/sites', { method: 'POST', body: { path: site, name: 'Site' } })).data.id;
    catalogId = (await mac(`/api/sites/${siteId}/catalogs`, { method: 'POST', body: { title: 'Retro games', template: 'retro-games' } })).data.id;
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('is off by default: no phone server, and no pairing code', async () => {
    const state = (await mac('/api/phone')).data;
    assert.equal(state.enabled, false);
    assert.equal(state.running, false);
    assert.equal(app.phonePort, null);
    assert.equal((await mac('/api/phone/pairing', { method: 'POST' })).status, 409);
  });

  it('turning it on starts the phone server; the phone page loads without pairing', async () => {
    const state = (await mac('/api/phone', { method: 'PUT', body: { enabled: true } })).data;
    assert.equal(state.enabled, true);
    assert.equal(state.running, true);
    phonePort = app.phonePort;
    assert.ok(phonePort > 0);
    assert.deepEqual(state.addresses, [`http://127.0.0.1:${phonePort}/phone/`]);
    const page = await raw(phonePort, '/phone/');
    assert.equal(page.status, 200);
    assert.match(page.text, /<title>/);
    assert.equal((await raw(phonePort, '/phone/vp/capture.js')).status, 200);
    assert.equal((await raw(phonePort, '/phone/downscale.js')).status, 200);
    const fill = await raw(phonePort, '/phone/lookup-fill.js');
    assert.equal(fill.status, 200);
    assert.match(fill.text, /export function fillFromMatch/);
    // only that one file is shared, never the source tree around it
    assert.notEqual((await raw(phonePort, '/phone/model.js')).status, 200);
    assert.notEqual((await raw(phonePort, '/phone/catalogs/model.js')).status, 200);
    assert.notEqual((await raw(phonePort, '/phone/lookup-fill.js/../model.js')).status, 200);
  });

  it('an unpaired phone gets nothing but the page', async () => {
    assert.equal((await phoneJson('/phone/api/me')).status, 401);
    assert.equal((await phoneJson('/phone/api/sites')).status, 401);
    assert.equal((await phoneJson(`/phone/api/sites/${siteId}/catalogs`)).status, 401);
  });

  it('a wrong code does not pair; the right one sets an HttpOnly cookie once', async () => {
    const { code, urls } = (await mac('/api/phone/pairing', { method: 'POST' })).data;
    assert.deepEqual(urls, [`http://127.0.0.1:${phonePort}/phone/?code=${code}`]);
    const wrong = code === '000000' ? '111111' : '000000';
    assert.equal((await phoneJson('/phone/api/pair', { method: 'POST', body: { code: wrong, name: 'x' } })).status, 403);
    const ok = await phoneJson('/phone/api/pair', { method: 'POST', body: { code, name: 'Test phone' } });
    assert.equal(ok.status, 200, ok.text);
    const set = ok.headers['set-cookie'][0];
    assert.match(set, new RegExp(`^${COOKIE}=`));
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    cookie = set.split(';')[0];
    assert.equal((await phoneJson('/phone/api/pair', { method: 'POST', body: { code, name: 'again' } })).status, 403);
    const me = await phoneJson('/phone/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.device.name, 'Test phone');
    assert.equal((await mac('/api/phone')).data.devices.length, 1);
  });

  it('the Mac’s own API and pages are not on the phone server, even for a paired phone', async () => {
    for (const path of ['/api/sites', '/app/index.html', '/api/phone', `/api/sites/${siteId}/catalogs`, '/src/app/server.js']) {
      assert.equal((await phoneJson(path)).status, 404, path);
    }
  });

  it('a paired phone lists sites and collections', async () => {
    const sites = await phoneJson('/phone/api/sites');
    assert.deepEqual(sites.data, [{ id: siteId, name: 'Site' }]);
    const catalogs = await phoneJson(`/phone/api/sites/${siteId}/catalogs`);
    assert.equal(catalogs.status, 200);
    assert.ok(JSON.stringify(catalogs.data).includes(catalogId));
  });

  it('a phone uploads a photo, adds a draft item with it, and edits it', async () => {
    const boundary = '----phone';
    const form = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shelf.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="access"\r\n\r\npublic\r\n--${boundary}--\r\n`),
    ]);
    const up = await raw(phonePort, `/phone/api/sites/${siteId}/media`, {
      method: 'POST', body: form,
      headers: { origin: `http://127.0.0.1:${phonePort}`, cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    assert.equal(up.status, 201, up.text);
    const file = up.data.filename;
    const img = await raw(phonePort, `/phone/media/${siteId}/${encodeURIComponent(file)}`, { headers: { cookie } });
    assert.equal(img.status, 200);

    const made = await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items`, {
      method: 'POST', body: { title: 'Zelda', photos: [{ file, main: true }], tags: ['nes'] },
    });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.data.status, 'draft');
    const edited = await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items/${made.data.id}`, {
      method: 'PUT', body: { title: 'The Legend of Zelda', status: 'published' },
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.data.title, 'The Legend of Zelda');
    assert.equal(edited.data.status, 'draft', 'a phone cannot publish by editing');
    const items = await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items`);
    assert.equal(items.data.items.length, 1);
    assert.deepEqual(items.data.tags.map((t) => t.tag ?? t), ['nes']);
  });

  it('a phone looks something up by typing or by a barcode photo, and fetches a cover; nothing else of the kind', async () => {
    const base = `/phone/api/sites/${siteId}/catalogs/${catalogId}`;
    const typed = await phoneJson(`${base}/lookup`, { method: 'POST', body: { query: 'zelda' } });
    assert.equal(typed.status, 200, typed.text);
    assert.equal(typed.data.matches[0].title, 'Zelda');
    const boundary = '----phonelk';
    const form = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="code.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const photo = await raw(phonePort, `${base}/lookup`, {
      method: 'POST', body: form,
      headers: { origin: `http://127.0.0.1:${phonePort}`, cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    assert.equal(photo.status, 200, photo.text);
    const sent = lookedUp.at(-1).input.image;
    assert.ok(sent instanceof Uint8Array && Buffer.from(sent).equals(PNG), 'the photo arrives intact');
    const cover = await raw(phonePort, `${base}/lookup/cover/igdb/7`, { headers: { cookie } });
    assert.equal(cover.status, 200);
    assert.equal(cover.headers['content-type'], 'image/png');
    assert.equal((await phoneJson(`${base}/lookup/cover/igdb/forged`)).status, 410);
    assert.equal((await phoneJson(`${base}/import`, { method: 'POST', body: { csv: 'a' } })).status, 404);
  });

  it('a phone cannot change who sees an item, its address, links or video', async () => {
    const itemId = (await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items`)).data.items[0].id;
    const path = `/phone/api/sites/${siteId}/catalogs/${catalogId}/items/${itemId}`;
    const before = (await mac(`/api/sites/${siteId}/catalogs/${catalogId}/items/${itemId}`)).data;
    const res = await phoneJson(path, { method: 'PUT', body: { access: 'private', slug: 'changed', links: [{ url: 'https://x.example' }], video: 'https://v.example', rating: 4 } });
    assert.equal(res.status, 200, res.text);
    const after = (await mac(`/api/sites/${siteId}/catalogs/${catalogId}/items/${itemId}`)).data;
    assert.equal(after.access, before.access);
    assert.equal(after.slug, before.slug);
    assert.deepEqual(after.links, before.links);
    assert.equal(after.video, before.video);
    assert.equal(after.rating, 4, 'what the phone edits still saves');
    const made = await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items`, { method: 'POST', body: { title: 'Pinned', access: 'private', slug: 'chosen' } });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.data.access, 'public', 'a new item follows the collection');
    assert.notEqual(made.data.slug, 'chosen');
  });

  it('encoded and dot-segment paths do not get past the allowlist', async () => {
    for (const p of [
      `/phone/api/sites/${siteId}/catalogs/%2e%2e/%2e%2e/documents`,
      `/phone/api/sites/${siteId}/catalogs/x%2F..%2F..%2Fdocuments`,
      `/phone/api/sites/${siteId}/../../api/sites`,
      `/phone/media/${siteId}/..%2F..%2Fpackage.json`,
      `/phone/media/${siteId}/%2e%2e%2fpackage.json`,
      '/phone/vp/..%2F..%2Fsrc%2Fapp%2Fphone.js',
    ]) {
      const res = await phoneJson(p);
      assert.notEqual(res.status, 200, p);
      assert.ok(!res.text.includes('cook-ssg') && !res.text.includes('createPhoneStore'), p);
    }
  });

  it('pairing again from a paired phone replaces its old entry', async () => {
    const { code } = (await mac('/api/phone/pairing', { method: 'POST' })).data;
    const ok = await phoneJson('/phone/api/pair', { method: 'POST', body: { code, name: 'Test phone 2' } });
    assert.equal(ok.status, 200, ok.text);
    const old = cookie;
    cookie = ok.headers['set-cookie'][0].split(';')[0];
    const devices = (await mac('/api/phone')).data.devices;
    assert.deepEqual(devices.map((d) => d.name), ['Test phone 2']);
    assert.equal((await raw(phonePort, '/phone/api/me', { headers: { cookie: old } })).status, 401);
  });

  it('a phone cannot publish, delete or change a design', async () => {
    const itemId = (await phoneJson(`/phone/api/sites/${siteId}/catalogs/${catalogId}/items`)).data.items[0].id;
    const base = `/phone/api/sites/${siteId}/catalogs/${catalogId}`;
    assert.equal((await phoneJson(`${base}/items/${itemId}/publish`, { method: 'POST', body: {} })).status, 404);
    assert.equal((await phoneJson(`${base}/publish-drafts`, { method: 'POST', body: {} })).status, 404);
    assert.equal((await phoneJson(`${base}/items/${itemId}`, { method: 'DELETE' })).status, 404);
    assert.equal((await phoneJson(base, { method: 'PUT', body: { title: 'x' } })).status, 404);
    assert.equal((await phoneJson(`/phone/api/sites/${siteId}/documents`)).status, 404);
    assert.equal((await mac(`/api/sites/${siteId}/catalogs/${catalogId}/items/${itemId}`)).data.status, 'draft');
  });

  it('a write from another origin, or with another Host, is refused', async () => {
    const path = `/phone/api/sites/${siteId}/catalogs/${catalogId}/items`;
    assert.equal((await phoneJson(path, { method: 'POST', body: { title: 'x' }, headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await phoneJson('/phone/api/me', { headers: { host: `evil.example:${phonePort}` } })).status, 403);
  });

  it('removing the phone on the Mac locks it out', async () => {
    const id = (await mac('/api/phone')).data.devices[0].id;
    assert.equal((await mac(`/api/phone/devices/${id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await phoneJson('/phone/api/me')).status, 401);
    assert.equal((await mac(`/api/phone/devices/${id}`, { method: 'DELETE' })).status, 404);
  });

  it('a port another program holds on this Mac only is reported as in use, not shared', async () => {
    const { createServer } = await import('node:net');
    const squatter = createServer();
    await new Promise((r) => squatter.listen(0, '127.0.0.1', r));
    const port = squatter.address().port;
    const other = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config-squat') }, git: fakeGit, phone: { port, addresses: () => [] } });
    try {
      const state = (await (await fetch(`${other.url}/api/phone`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}' })).json());
      assert.equal(state.running, false);
      assert.match(state.error, new RegExp(`Port ${port} is in use`));
    } finally {
      await other.close();
      await new Promise((r) => squatter.close(r));
    }
  });

  it('the switch is remembered across a restart, and turning it off closes the phone server', async () => {
    await app.close();
    app = await start();
    assert.equal((await mac('/api/phone')).data.running, true);
    phonePort = app.phonePort;
    assert.equal((await raw(phonePort, '/phone/')).status, 200);
    const off = (await mac('/api/phone', { method: 'PUT', body: { enabled: false } })).data;
    assert.equal(off.running, false);
    assert.equal(app.phonePort, null);
    await assert.rejects(raw(phonePort, '/phone/'));
    assert.equal((await mac('/api/phone', { method: 'PUT', body: { enabled: 'yes' } })).status, 400);
  });
});
