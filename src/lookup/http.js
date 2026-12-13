import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

/** User-Agent sent on every outside request. Identifies the software only. */
export const USER_AGENT = `VanillaPress/${version}`;

/**
 * One match from a lookup source (books or games).
 * @typedef {{
 *   source: 'openlibrary'|'upcitemdb'|'igdb',
 *   id: string,
 *   title: string,
 *   line: string,
 *   coverUrl: string|null,
 *   fields: Record<string, string|number>,
 *   lists: Record<string, string[]>,
 *   credit: { name: string, site: string, siteUrl: string, url: string }
 * }} Match
 */

/** An error whose message is safe to show the owner as it is. */
export class LookupError extends Error {
  /**
   * @param {string} message
   * @param {number} [status] the HTTP status, when the source answered with one
   * @param {'input'|'source'} [kind] 'input': what the owner gave can't be used; 'source': an outside source failed
   */
  constructor(message, status, kind = 'source') {
    super(message);
    this.name = 'LookupError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

/**
 * Fetch JSON from an outside source with a timeout and plain error messages.
 * GET by default; pass `method` and a text `body` for POST (used by IGDB).
 * Resolves null on 404. Throws LookupError on timeout, network failure,
 * other non-2xx, or unparsable JSON. Messages never include the URL or headers.
 * @param {string} url
 * @param {{ fetch?: typeof fetch, timeoutMs?: number, headers?: Record<string,string>,
 *           source?: string, method?: string, body?: string }} [opts]
 * @returns {Promise<any|null>}
 */
export async function getJson(url, { fetch: f = globalThis.fetch, timeoutMs = 8000, headers = {}, source = 'The lookup service', method = 'GET', body } = {}) {
  const tail = 'try again or fill it in by hand.';
  const ctl = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('timeout')); }, timeoutMs); });
  timedOut.catch(() => {});
  try {
    let res;
    let text;
    try {
      const init = { method, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers }, signal: ctl.signal };
      if (body !== undefined) init.body = body;
      const work = (async () => {
        const r = await f(url, init);
        if (r.status === 404) return null;
        if (!r.ok) throw new LookupError(`${source} had a problem (${r.status}); ${tail}`, r.status);
        return { r, t: await r.text() };
      })();
      work.catch(() => {});
      const got = await Promise.race([work, timedOut]);
      if (got === null) return null;
      res = got.r;
      text = got.t;
    } catch (err) {
      if (err instanceof LookupError) throw err;
      throw new LookupError(`${source} didn't answer; ${tail}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new LookupError(`${source} sent something unexpected; ${tail}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch raw bytes (a cover image) with the same timeout and plain messages as getJson.
 * Resolves null on 404, on a body larger than maxBytes (reading stops as soon as
 * it is exceeded), or when `allow` refuses the URL. Redirects are followed by hand
 * (at most 3), each checked with `allow`; more than 3 resolves null.
 * @param {string} url
 * @param {{ fetch?: typeof fetch, timeoutMs?: number, source?: string, maxBytes?: number,
 *           allow?: (url: string) => Promise<boolean> }} [opts]
 * @returns {Promise<Uint8Array|null>}
 */
export async function getBytes(url, { fetch: f = globalThis.fetch, timeoutMs = 8000, source = 'The lookup service', maxBytes = Infinity, allow } = {}) {
  const tail = 'try again or fill it in by hand.';
  const ctl = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error('timeout')); }, timeoutMs); });
  timedOut.catch(() => {});
  try {
    const work = (async () => {
      let current = url;
      for (let hops = 0; ; hops++) {
        if (allow && !(await allow(current))) return null;
        const res = await f(current, { method: 'GET', headers: { 'User-Agent': USER_AGENT }, redirect: 'manual', signal: ctl.signal });
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          const loc = res.headers?.get?.('location');
          if (!loc || hops >= 3) return null;
          try { current = new URL(loc, current).href; } catch { return null; }
          continue;
        }
        if (res.status === 404) return null;
        if (!res.ok) throw new LookupError(`${source} had a problem (${res.status}); ${tail}`, res.status);
        const len = Number(res.headers?.get?.('content-length'));
        if (Number.isFinite(len) && len > maxBytes) return null;
        if (!res.body?.getReader) {
          const b = new Uint8Array(await res.arrayBuffer());
          return b.length > maxBytes ? null : b;
        }
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > maxBytes) { reader.cancel().catch(() => {}); return null; }
          chunks.push(value);
        }
        const out = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) { out.set(c, at); at += c.length; }
        return out;
      }
    })();
    work.catch(() => {});
    return await Promise.race([work, timedOut]);
  } catch (err) {
    if (err instanceof LookupError) throw err;
    throw new LookupError(`${source} didn't answer; ${tail}`);
  } finally {
    clearTimeout(timer);
  }
}
