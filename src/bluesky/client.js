// A small AT Protocol client: sign in with an app password, find the account's
// PDS from its DID document, and read/write records. The fetch is injected so
// tests run against a stand-in server and never touch the network.

/** An error from Bluesky. `code` says what to do about it; the message never holds the app password. */
export class BlueskyError extends Error {
  /**
   * @param {'AuthFailed'|'RecordExists'|'NotFound'|'RateLimited'|'Network'|'Other'} code
   * @param {string} message
   * @param {number} [status] the HTTP status, when there was one
   */
  constructor(code, message, status) {
    super(message);
    this.name = 'BlueskyError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/**
 * @typedef {{
 *   did: string, handle: string, pds: string,
 *   createRecord(a: { collection: string, record: object, rkey?: string }): Promise<{ uri: string, cid: string }>,
 *   getRecord(a: { collection: string, rkey: string }): Promise<{ uri: string, cid: string, value: any }|null>,
 *   putRecord(a: { collection: string, rkey: string, record: object, swapRecord?: string }): Promise<{ uri: string, cid: string }>,
 *   deleteRecord(a: { collection: string, rkey: string }): Promise<void>,
 *   uploadBlob(bytes: Uint8Array, mimeType: string): Promise<any>,
 *   resolveHandle(handle: string): Promise<string|null>
 * }} BlueskyClient
 */

const trimSlash = (u) => u.replace(/\/+$/, '');
const APPVIEW_URL = 'https://public.api.bsky.app';
const ok = (r) => r.status >= 200 && r.status < 300;

/** One HTTP exchange. Resolves { status, body }; throws Network on a failed fetch. */
async function request(f, url, init, limit, scrub) {
  let res;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(limit) });
  } catch (e) {
    const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new BlueskyError('Network', scrub(timedOut ? 'Bluesky took too long to answer (timed out).' : `Could not reach Bluesky: ${e && e.message ? e.message : e}`));
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

/** Turn an XRPC error answer into a BlueskyError. */
function fromAnswer(status, body, scrub) {
  const name = body && typeof body.error === 'string' ? body.error : '';
  const text = body && typeof body.message === 'string' ? body.message : '';
  const message = scrub(`${name || `HTTP ${status}`}${text ? `: ${text}` : ''}`);
  let code = 'Other';
  if (status === 401 || name === 'AuthenticationRequired' || name === 'AuthFactorTokenRequired') code = 'AuthFailed';
  else if (name === 'RecordAlreadyExists' || (name === 'InvalidRequest' && /already exists/i.test(text))) code = 'RecordExists';
  else if (name === 'RecordNotFound') code = 'NotFound';
  else if (status === 429) code = 'RateLimited';
  return new BlueskyError(code, message, status);
}

/**
 * A handle's DID from the public app view, without signing in (no token is sent).
 * @param {string} handle
 * @param {{ fetch?: typeof fetch, appViewUrl?: string, timeoutMs?: number, scrub?: (s: string) => string }} [opts]
 * @returns {Promise<string|null>} null when there is no such account
 */
export async function resolveBlueskyHandle(handle, {
  fetch: f = globalThis.fetch, appViewUrl = APPVIEW_URL, timeoutMs = 15000, scrub = String,
} = {}) {
  const r = await request(f, `${trimSlash(appViewUrl)}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
    { method: 'GET', headers: { Accept: 'application/json' } }, timeoutMs, scrub);
  if (ok(r) && r.body && typeof r.body.did === 'string') return r.body.did;
  if (r.status === 400 || r.status === 404) return null;
  throw fromAnswer(r.status, r.body, scrub);
}

/**
 * Sign in and return a client for the account.
 * @param {{ handle: string, appPassword: string, fetch?: typeof fetch, plcUrl?: string, appViewUrl?: string }} opts
 * @returns {Promise<BlueskyClient>}
 */
export async function createBlueskyClient({
  handle, appPassword, fetch: f = globalThis.fetch, timeoutMs = 15000, uploadTimeoutMs = 60000,
  plcUrl = 'https://plc.directory', appViewUrl = APPVIEW_URL,
}) {
  /** Keep the app password out of anything we say. */
  const scrub = (s) => (appPassword ? String(s).split(appPassword).join('***') : String(s));

  /** One HTTP exchange. Resolves { status, body }; throws Network on a failed fetch. */
  const exchange = (url, init, limit = timeoutMs) => request(f, url, init, limit, scrub);

  async function getJson(url) {
    const r = await exchange(url, { method: 'GET', headers: { Accept: 'application/json' } });
    return r;
  }

  /** @param {string} h @returns {Promise<string|null>} */
  const resolveHandle = (h) => resolveBlueskyHandle(h, { fetch: f, appViewUrl, timeoutMs, scrub });

  async function didDocument(did) {
    let url;
    if (did.startsWith('did:plc:')) url = `${trimSlash(plcUrl)}/${did}`;
    else if (did.startsWith('did:web:')) {
      const rest = did.slice('did:web:'.length);
      let host = '';
      try { host = decodeURIComponent(rest); } catch { host = ''; }
      if (!host || rest.includes(':') || /[/?#@\\\s]/.test(host)) throw new BlueskyError('Other', `Unsupported did:web account id ${did} (only a plain host is supported).`);
      url = `https://${host}/.well-known/did.json`;
    } else throw new BlueskyError('Other', `Unsupported account id ${did}`);
    const r = await getJson(url);
    if (!ok(r) || !r.body) throw new BlueskyError('Other', `Could not read the account's DID document (HTTP ${r.status}).`, r.status);
    if (r.body.id !== did) throw new BlueskyError('Other', "The DID document is for a different account than the handle's.");
    return r.body;
  }

  const foundDid = await resolveHandle(handle);
  if (!foundDid) throw new BlueskyError('NotFound', `Bluesky has no account named ${handle}.`);
  const doc = await didDocument(foundDid);
  const service = (doc.service || []).find((s) => typeof s.id === 'string' && s.id.endsWith('#atproto_pds'));
  if (!service || typeof service.serviceEndpoint !== 'string') throw new BlueskyError('Other', 'The account has no Bluesky server (PDS) in its DID document.');
  const pds = trimSlash(service.serviceEndpoint);
  let pdsUrl;
  try { pdsUrl = new URL(pds); } catch { throw new BlueskyError('Other', 'The account lists a Bluesky server (PDS) address that is not a URL.'); }
  const loopback = pdsUrl.hostname === '127.0.0.1' || pdsUrl.hostname === 'localhost';
  if (pdsUrl.protocol !== 'https:' && !(pdsUrl.protocol === 'http:' && loopback)) {
    throw new BlueskyError('Other', 'The account\'s Bluesky server (PDS) is not an https address, so nothing was sent to it.');
  }

  const post = (path, bearer, payload) => exchange(`${pds}/xrpc/${path}`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(payload),
  });

  const created = await post('com.atproto.server.createSession', null, { identifier: handle, password: appPassword });
  if (!ok(created) || !created.body || !created.body.accessJwt) {
    const err = fromAnswer(created.status, created.body, scrub);
    // A sign-in that is refused for any reason is a sign-in problem.
    if (created.status === 400 || created.status === 403) throw new BlueskyError('AuthFailed', err.message, created.status);
    throw err;
  }
  let session = created.body;
  const did = session.did || foundDid;
  if (did !== foundDid) throw new BlueskyError('AuthFailed', 'The sign-in answered for a different account than the handle.');

  let refreshing = null;
  /** Renew the session; callers that arrive together share one refresh (a PDS may rotate the refresh token). */
  function refresh(usedToken) {
    if (session.accessJwt !== usedToken) return Promise.resolve(); // someone already renewed it
    if (!refreshing) {
      refreshing = (async () => {
        const r = await exchange(`${pds}/xrpc/com.atproto.server.refreshSession`, {
          method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${session.refreshJwt}`, Accept: 'application/json' },
        });
        if (!ok(r) || !r.body || !r.body.accessJwt) throw new BlueskyError('AuthFailed', 'The Bluesky session ended and could not be renewed.', r.status);
        session = { ...session, ...r.body };
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  /** Run an authenticated call (`run(token)` does the POST or GET); renew an expired session once and retry. */
  async function authed(run) {
    const used = session.accessJwt;
    let r = await run(used);
    if (!ok(r) && r.body && r.body.error === 'ExpiredToken') {
      await refresh(used);
      r = await run(session.accessJwt);
    }
    if (!ok(r)) throw fromAnswer(r.status, r.body, scrub);
    if (!r.body || typeof r.body !== 'object') throw new BlueskyError('Other', 'Bluesky answered with nothing where an answer was expected.', r.status);
    return r.body;
  }

  return {
    did,
    handle: session.handle || handle,
    pds,
    resolveHandle,

    async createRecord({ collection, record, rkey }) {
      const body = await authed((t) => post('com.atproto.repo.createRecord', t, { repo: did, collection, record, ...(rkey ? { rkey } : {}) }));
      return { uri: body.uri, cid: body.cid };
    },

    async getRecord({ collection, rkey }) {
      const qs = new URLSearchParams({ repo: did, collection, rkey });
      try {
        const body = await authed((t) => exchange(`${pds}/xrpc/com.atproto.repo.getRecord?${qs}`, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${t}` } }));
        return { uri: body.uri, cid: body.cid, value: body.value };
      } catch (e) {
        if (e instanceof BlueskyError && e.code === 'NotFound') return null;
        throw e;
      }
    },

    async putRecord({ collection, rkey, record, swapRecord }) {
      const body = await authed((t) => post('com.atproto.repo.putRecord', t, { repo: did, collection, rkey, record, ...(swapRecord ? { swapRecord } : {}) }));
      return { uri: body.uri, cid: body.cid };
    },

    async deleteRecord({ collection, rkey }) {
      await authed((t) => post('com.atproto.repo.deleteRecord', t, { repo: did, collection, rkey }));
    },

    async uploadBlob(bytes, mimeType) {
      const body = await authed((t) => exchange(`${pds}/xrpc/com.atproto.repo.uploadBlob`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': mimeType, Accept: 'application/json', Authorization: `Bearer ${t}` }, body: bytes,
      }, uploadTimeoutMs));
      return body.blob;
    },
  };
}
