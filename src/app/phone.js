/**
 * Phone capture (Collections Phase 2): a second, small server on the home
 * network that serves only the phone page and the handful of collection
 * requests it needs. Off until the owner turns it on; a phone gets in only
 * after pairing with a one-time code shown on the Mac.
 *
 * - The switch and the paired phones live in `<config>/phone.json`. A phone's
 *   key is stored only as a SHA-256 hash; the phone keeps the key in an
 *   HttpOnly cookie.
 * - Pairing codes are kept in memory: one at a time, six digits, ten minutes,
 *   used once, and dropped after five wrong tries.
 * - Requests: the Host must be an IP address, a `.local` name or localhost
 *   (DNS rebinding); a write must come from the page's own origin (CSRF).
 * - Only the routes in PHONE_ROUTES reach a site: list and read collections,
 *   add and edit items, add a list choice, upload a photo. Never publish,
 *   delete, or a collection's design.
 *
 * @module app/phone
 */

import { createServer } from 'node:http';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces, hostname as osHostname } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { configDir } from './registry.js';
import { writeFileAtomic } from '../sync/atomic-write.js';
import { sendJson } from '../server/router.js';
import { serveFile, serveStatic, MEDIA_HEADERS } from '../server/static.js';

/** The phone server's port is the app's + 2 (the program server has + 1). */
export const PHONE_PORT_OFFSET = 2;
export const COOKIE = 'vp_phone';
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_TRIES = 5;
const COOKIE_MAX_AGE = 10 * 365 * 24 * 60 * 60; // ten years: a phone stays paired until removed
const LAST_SEEN_EVERY_MS = 60 * 1000;
const NAME_MAX = 60;

const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

// --- The switch and the paired phones -------------------------------------------------

/**
 * @param {{ env?: NodeJS.ProcessEnv, now?: () => number }} [options]
 */
export function createPhoneStore({ env = process.env, now = Date.now } = {}) {
  const file = join(configDir(env), 'phone.json');
  let data = read();

  function read() {
    try {
      if (!existsSync(file)) return { enabled: false, devices: [] };
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      return {
        enabled: raw.enabled === true,
        devices: Array.isArray(raw.devices) ? raw.devices.filter((d) => d && typeof d.id === 'string' && typeof d.keyHash === 'string') : [],
      };
    } catch (err) {
      console.warn(`phone.json unreadable, phone capture off: ${err.message}`);
      return { enabled: false, devices: [] };
    }
  }
  const save = () => writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
  const iso = () => new Date(now()).toISOString();
  const shown = (d) => ({ id: d.id, name: d.name, paired: d.paired, lastSeen: d.lastSeen });

  return {
    get enabled() { return data.enabled; },
    setEnabled(on) { data.enabled = Boolean(on); save(); },
    devices: () => data.devices.map(shown),
    /** A new paired phone: returns its key (for the cookie) once; only the hash is kept. */
    addDevice(name) {
      const key = randomBytes(32).toString('base64url');
      const device = {
        id: `phone_${randomBytes(6).toString('hex')}`,
        name: String(name || '').trim().slice(0, NAME_MAX) || 'Phone',
        keyHash: hashKey(key), paired: iso(), lastSeen: iso(),
      };
      data.devices.push(device);
      save();
      return { device: shown(device), key };
    },
    removeDevice(id) {
      const before = data.devices.length;
      data.devices = data.devices.filter((d) => d.id !== id);
      if (data.devices.length === before) return false;
      save();
      return true;
    },
    /** The paired phone with this key, or null. Notes when it was last seen (at most once a minute). */
    deviceForKey(key) {
      if (!key) return null;
      const want = Buffer.from(hashKey(key), 'hex');
      const found = data.devices.find((d) => {
        const have = Buffer.from(d.keyHash, 'hex');
        return have.length === want.length && timingSafeEqual(have, want);
      });
      if (!found) return null;
      if (now() - Date.parse(found.lastSeen || 0) > LAST_SEEN_EVERY_MS) {
        found.lastSeen = iso();
        try { save(); } catch { /* lastSeen is a nicety */ }
      }
      return shown(found);
    },
  };
}

// --- Pairing codes --------------------------------------------------------------------

/**
 * One pairing code at a time, in memory.
 * @param {{ now?: () => number }} [options]
 */
export function createPairing({ now = Date.now } = {}) {
  let current = null; // { code, expiresAt, tries }
  return {
    /** A new code; any earlier one stops working. */
    issue() {
      current = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expiresAt: now() + CODE_TTL_MS, tries: 0 };
      return { code: current.code, expiresAt: new Date(current.expiresAt).toISOString() };
    },
    /** Whether `code` is the live code; a right code is used up, five wrong ones drop it. */
    redeem(code) {
      if (!current || now() > current.expiresAt) { current = null; return false; }
      const given = Buffer.from(String(code ?? '').trim());
      const want = Buffer.from(current.code);
      if (given.length === want.length && timingSafeEqual(given, want)) {
        current = null;
        return true;
      }
      current.tries += 1;
      if (current.tries >= CODE_TRIES) current = null;
      return false;
    },
    cancel() { current = null; },
  };
}

// --- Addresses ------------------------------------------------------------------------

let bonjourCache;
/** The Mac's Bonjour name (`TAP-M4.local`), or null; asked once (the Phone screen polls). */
function bonjourName() {
  if (bonjourCache === undefined) bonjourCache = readBonjourName();
  return bonjourCache;
}
function readBonjourName() {
  if (process.platform === 'darwin') {
    try {
      const name = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }).trim();
      if (/^[A-Za-z0-9-]+$/.test(name)) return `${name}.local`;
    } catch { /* fall through */ }
  }
  const h = osHostname();
  return /\.local$/i.test(h) ? h : null;
}

/**
 * Where a phone on the home network can reach the phone page: the Mac's
 * `.local` name first (it survives a new IP address), then its IPv4 addresses
 * on the home network (VPN tunnels left out).
 * @param {number} port
 * @param {{ interfaces?: ReturnType<typeof networkInterfaces>, name?: string|null }} [given] for tests
 * @returns {string[]} base URLs like `http://TAP-M4.local:3019`
 */
export function phoneAddresses(port, { interfaces = networkInterfaces(), name = bonjourName() } = {}) {
  const out = [];
  if (name) out.push(`http://${name}:${port}`);
  for (const [ifname, list] of Object.entries(interfaces)) {
    if (/^(utun|awdl|llw|lo|bridge100)/.test(ifname)) continue;
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`);
    }
  }
  return out;
}

// --- Requests -------------------------------------------------------------------------

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether the phone server may answer this request at all.
 * @param {{ method?: string, url?: string, headers: Object }} req
 * @param {number} port
 */
export function checkPhoneRequest(req, port) {
  const host = String(req.headers.host || '').toLowerCase();
  const m = host.match(/^(.+):(\d+)$/);
  if (!m || Number(m[2]) !== port) return false;
  const name = m[1];
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
  const ipv6 = /^\[[0-9a-f:.]+\]$/.test(name);
  if (!(ipv4 || ipv6 || name === 'localhost' || /^[a-z0-9-]+\.local$/.test(name))) return false;
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site' || site === 'same-site') return false;
  if (SAFE.has(String(req.method || 'GET').toUpperCase())) return true;
  const origin = req.headers.origin;
  return origin === undefined || String(origin).toLowerCase() === `http://${host}`;
}

/** What a paired phone may ask of a site, after `/api/sites/<id>`. */
const PHONE_ROUTES = [
  ['GET', /^\/catalogs$/],
  ['GET', /^\/catalogs\/templates$/],
  ['GET', /^\/catalogs\/[^/]+$/],
  ['GET', /^\/catalogs\/[^/]+\/items$/],
  ['GET', /^\/catalogs\/[^/]+\/items\/[^/]+$/],
  ['POST', /^\/catalogs\/[^/]+\/items$/],
  ['PUT', /^\/catalogs\/[^/]+\/items\/[^/]+$/],
  ['POST', /^\/catalogs\/[^/]+\/choices$/],
  ['POST', /^\/catalogs\/[^/]+\/lookup$/],
  ['GET', /^\/catalogs\/[^/]+\/lookup\/cover\/[^/]+\/[^/]+$/],
  ['POST', /^\/media$/],
];

/**
 * Whether a phone may make this site request.
 * @param {string} method
 * @param {string} rest the path after `/api/sites/<id>`
 */
export function phoneMayAsk(method, rest) {
  if (rest === '/catalogs/templates' && method !== 'GET') return false;
  return PHONE_ROUTES.some(([m, re]) => m === method && re.test(rest));
}

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Read a small JSON body (the pairing request), at most 4 KB. */
function readJson(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 4096) { req.destroy(); resolve(null); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

const SITE_REQUEST = /^\/phone\/api\/sites\/([^/]+)(\/.*)$/;
const MEDIA_REQUEST = /^\/phone\/media\/([^/]+)\/([^/]+)$/;

/** Throw EADDRINUSE when something already listens on 127.0.0.1:port. */
function probeLoopback(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
}

/**
 * Start the phone server.
 * @param {{
 *   port: number, host?: string, root: string,
 *   store: ReturnType<typeof createPhoneStore>, pairing: ReturnType<typeof createPairing>,
 *   sites: () => { id: string, name?: string, path: string }[],
 *   handleSite: (req: any, res: any, pathname: string) => Promise<void>,
 * }} options root: the Vanilla Press folder (for app/phone and VB's files)
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export async function startPhoneServer({ port, host = '0.0.0.0', root, store, pairing, sites, handleSite }) {
  const mounts = [
    { prefix: '/phone/vp/', dir: join(root, 'app', 'phone') },
    { prefix: '/assets/vb/', dir: join(root, 'node_modules', 'vanilla-breeze', 'dist', 'cdn') },
  ];
  let bound = port;

  const server = createServer(async (req, res) => {
    try {
      if (!checkPhoneRequest(req, bound)) return sendJson(res, 403, { error: 'Forbidden' });
      const url = new URL(req.url, 'http://phone');
      const path = url.pathname;
      const method = req.method.toUpperCase();

      if (path === '/' || path === '/phone') {
        res.writeHead(302, { Location: `/phone/${url.search}` });
        return res.end();
      }
      if (path === '/phone/' && (method === 'GET' || method === 'HEAD')) {
        if (serveFile(res, join(root, 'app', 'phone', 'index.html'), { req })) return;
      }
      if (path === '/phone/downscale.js' && method === 'GET') {
        if (serveFile(res, join(root, 'app', 'assets', 'js', 'downscale.js'), { req })) return;
      }
      if (path === '/phone/lookup-fill.js' && method === 'GET') {
        // The one shared file (pure, no imports) the capture page fills the form with.
        if (serveFile(res, join(root, 'src', 'catalogs', 'lookup-fill.js'), { req })) return;
      }
      if ((method === 'GET' || method === 'HEAD') && serveStatic(req, res, mounts)) return;

      if (path === '/phone/api/pair' && method === 'POST') {
        const body = await readJson(req);
        if (!body || !pairing.redeem(body.code)) {
          return sendJson(res, 403, { error: 'That code didn’t work. Make a new one on the Mac and scan it again.' });
        }
        // A phone pairing again (a new code, or after clearing a Home Screen copy) replaces its old entry.
        const previous = store.deviceForKey(cookieValue(req, COOKIE));
        const { device, key } = store.addDevice(body.name);
        if (previous) store.removeDevice(previous.id);
        res.setHeader('Set-Cookie', `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`);
        return sendJson(res, 200, { device });
      }

      // Everything else needs a paired phone.
      const device = store.deviceForKey(cookieValue(req, COOKIE));
      if (!device) return sendJson(res, 401, { error: 'This phone isn’t paired.' });

      if (path === '/phone/api/me' && method === 'GET') return sendJson(res, 200, { device });
      if (path === '/phone/api/sites' && method === 'GET') {
        return sendJson(res, 200, sites().map((s) => ({ id: s.id, name: s.name || s.id })));
      }

      const media = path.match(MEDIA_REQUEST);
      if (media && (method === 'GET' || method === 'HEAD')) {
        let id;
        try { id = decodeURIComponent(media[1]); } catch { id = null; }
        const site = id && sites().find((s) => s.id === id);
        if (site) {
          const rewritten = { ...req, method: req.method, headers: req.headers, url: `/m/${media[2]}` };
          if (serveStatic(rewritten, res, [{ prefix: '/m/', dir: join(site.path, 'src', 'media') }], { headers: MEDIA_HEADERS })) return;
        }
        return sendJson(res, 404, { error: 'Not found' });
      }

      const siteReq = path.match(SITE_REQUEST);
      if (siteReq && phoneMayAsk(method, siteReq[2])) {
        const target = `/api/sites/${siteReq[1]}${siteReq[2]}`;
        req.url = target + url.search;
        req.vpPhone = true; // catalog-routes takes only what a phone may edit (PHONE_ITEM_KEYS)
        return await handleSite(req, res, target);
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.message === 'Invalid JSON body' ? 400 : 500, { error: err.message });
    }
  });

  // macOS lets 0.0.0.0:P bind while another program holds 127.0.0.1:P (the program
  // server's fallback port, say); this Mac's own requests would then reach that one.
  if (port && host === '0.0.0.0') await probeLoopback(port);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });
  bound = server.address().port;
  // A later server error (EMFILE on accept, say) is logged, never left to crash the app.
  server.on('error', (err) => console.warn(`Phone capture server: ${err.message}`));

  return {
    port: bound,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
