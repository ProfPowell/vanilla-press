// A stand-in for Bluesky (identity, PDS and app view in one) for tests and for
// trying VP by hand. Listens on 127.0.0.1 only.
//   node test/fixtures/bluesky-standin.js --port 4399 --handle tester.test --password test-pass
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const json = (status, body) => ({ status, body });
const xerr = (status, error, message) => json(status, { error, message });

function fakeCid(value) {
  const h = createHash('sha256').update(JSON.stringify(value)).digest('base64url').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `bafyrei${h.slice(0, 44)}`;
}

/**
 * @param {{ handle: string, did?: string, password: string, port?: number, onCall?: (c: object) => void }} opts
 * @returns {Promise<{ url: string, fetch: typeof fetch, records: Map<string, object>, calls: object[], blobs: Map<string, Uint8Array>, failNext(op: string, opts?: object): void, expireAccessTokens(): void, close(): Promise<void> }>}
 */
export async function startBlueskyStandin({ handle, did = 'did:plc:standinaccount0000000000', password, port = 0, onCall } = {}) {
  /** @type {Map<string, {cid: string, value: object}>} */
  const store = new Map();
  const blobs = new Map();
  const calls = [];
  let url = '';
  let generation = 1; // access tokens are access-<generation>-<n>
  let valid = new Set();
  let issued = 0;
  let refreshIssued = 0;
  const refreshValid = new Set(); // refresh tokens rotate: each works once
  /** One-shot failures: { op, when, status, error } (see failNext). */
  const failures = [];

  const issue = () => { issued += 1; const t = `access-${generation}-${issued}`; valid.add(t); return t; };
  const session = () => { refreshIssued += 1; const r = `refresh-${refreshIssued}`; refreshValid.add(r); return { did, handle, accessJwt: issue(), refreshJwt: r }; };

  // `records` shows what the repo holds: uri -> record value.
  const records = new Map();
  const sync = (uri) => { const e = store.get(uri); if (e) records.set(uri, e.value); else records.delete(uri); };

  function handleRequest(method, pathname, search, headers, raw) {
    const q = new URLSearchParams(search);
    const auth = (headers.authorization || '').replace(/^Bearer /, '');
    const ctype = headers['content-type'] || '';
    const body = ctype.includes('json') && raw.length ? JSON.parse(raw.toString('utf8')) : null;

    if (pathname === `/${did}`) {
      return json(200, { '@context': ['https://www.w3.org/ns/did/v1'], id: did, alsoKnownAs: [`at://${handle}`],
        service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: url }] });
    }
    if (pathname === '/.well-known/did.json') {
      return json(200, { id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: url }] });
    }
    if (pathname === '/xrpc/com.atproto.identity.resolveHandle') {
      return q.get('handle') === handle ? json(200, { did }) : xerr(400, 'InvalidRequest', 'Unable to resolve handle');
    }
    if (pathname === '/xrpc/com.atproto.server.createSession') {
      if (!body || body.password !== password || (body.identifier !== handle && body.identifier !== did)) {
        return xerr(401, 'AuthenticationRequired', 'Invalid identifier or password');
      }
      return json(200, session());
    }
    if (pathname === '/xrpc/com.atproto.server.refreshSession') {
      if (!refreshValid.delete(auth)) return xerr(400, 'InvalidToken', 'Bad refresh token');
      return json(200, session());
    }
    if (!pathname.startsWith('/xrpc/com.atproto.repo.')) return xerr(404, 'MethodNotImplemented', 'No such method');
    if (!valid.has(auth)) {
      return auth.startsWith('access-') ? xerr(400, 'ExpiredToken', 'Token has expired') : xerr(401, 'AuthenticationRequired', 'Authentication Required');
    }
    const op = pathname.slice('/xrpc/com.atproto.repo.'.length);
    const failAt = failures.findIndex((f) => f.op === op && (!f.when || f.when(body)));
    if (failAt >= 0) {
      const [f] = failures.splice(failAt, 1);
      return xerr(f.status, f.error, 'Failed on purpose by the stand-in');
    }
    const uriOf = (c, r) => `at://${did}/${c}/${r}`;
    if (op === 'uploadBlob') {
      const cid = fakeCid([...raw]);
      blobs.set(cid, new Uint8Array(raw));
      return json(200, { blob: { $type: 'blob', ref: { $link: cid }, mimeType: ctype, size: raw.length } });
    }
    if (op === 'getRecord') {
      const uri = uriOf(q.get('collection'), q.get('rkey'));
      const e = store.get(uri);
      return e ? json(200, { uri, cid: e.cid, value: e.value }) : xerr(400, 'RecordNotFound', `Could not locate record: ${uri}`);
    }
    if (!body || body.repo !== did) return xerr(400, 'InvalidRequest', 'Invalid repo');
    if (op === 'createRecord') {
      const rkey = body.rkey || `auto${store.size + 1}`;
      const uri = uriOf(body.collection, rkey);
      if (store.has(uri)) return xerr(400, 'RecordAlreadyExists', `Record already exists: ${uri}`);
      const cid = fakeCid(body.record);
      store.set(uri, { cid, value: body.record });
      sync(uri);
      return json(200, { uri, cid });
    }
    if (op === 'putRecord') {
      const uri = uriOf(body.collection, body.rkey);
      const cur = store.get(uri);
      if (body.swapRecord && (!cur || cur.cid !== body.swapRecord)) {
        return xerr(400, 'InvalidSwap', 'Record was at a different version than swapRecord expected');
      }
      const cid = fakeCid(body.record);
      store.set(uri, { cid, value: body.record });
      sync(uri);
      return json(200, { uri, cid });
    }
    if (op === 'deleteRecord') {
      const uri = uriOf(body.collection, body.rkey);
      store.delete(uri);
      sync(uri);
      return json(200, {});
    }
    return xerr(404, 'MethodNotImplemented', 'No such method');
  }

  function respond(method, pathname, search, headers, raw) {
    const out = handleRequest(method, pathname, search, headers, raw);
    let logged = null;
    if ((headers['content-type'] || '').includes('json') && raw.length) {
      try { logged = JSON.parse(raw.toString('utf8')); if (logged && 'password' in logged) logged.password = '***'; } catch { logged = null; }
    } else if (raw.length) logged = `${raw.length} bytes`;
    const call = { method, path: pathname + (search || ''), status: out.status, body: logged };
    calls.push(call);
    if (onCall) onCall(call);
    return out;
  }

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const out = respond(req.method, u.pathname, u.search, req.headers, Buffer.concat(chunks));
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  url = `http://127.0.0.1:${server.address().port}`;

  /** Sends any URL (plc.directory, the app view, the PDS) to this server, by path. */
  const standinFetch = (input, init) => {
    const u = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    return fetch(`${url}${u.pathname}${u.search}`, init);
  };

  return {
    url,
    fetch: standinFetch,
    records,
    blobs,
    calls,
    /**
     * Make the next repo call `op` (e.g. 'createRecord') fail once; `when(body)` picks which call.
     * @param {string} op
     * @param {{ when?: (body: any) => boolean, status?: number, error?: string }} [opts]
     */
    failNext(op, { when, status = 500, error = 'InternalServerError' } = {}) { failures.push({ op, when, status, error }); },
    /** Make every access token issued so far answer ExpiredToken. */
    expireAccessTokens() { generation += 1; valid = new Set(); },
    close() { server.closeAllConnections?.(); return new Promise((resolve) => server.close(() => resolve())); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const handle = opt('handle', 'tester.test');
  const s = await startBlueskyStandin({
    handle, did: opt('did', 'did:plc:standinaccount0000000000'), password: opt('password', 'test-pass'),
    port: Number(opt('port', 4399)),
    onCall: (c) => console.log(`${c.method} ${c.path} -> ${c.status}${c.body ? ` ${typeof c.body === 'string' ? c.body : JSON.stringify(c.body)}` : ''}`),
  });
  console.log(`Bluesky stand-in for ${handle} at ${s.url} (127.0.0.1 only)`);
}
