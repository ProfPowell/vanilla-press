import { getJson, LookupError } from './http.js';

const SOURCE = 'The game database';
const NAME = 'IGDB';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const GAMES_URL = 'https://api.igdb.com/v4/games';
const FIELDS = 'name,first_release_date,platforms.name,platforms.abbreviation,genres.name,involved_companies.company.name,involved_companies.publisher,involved_companies.developer,cover.image_id,slug';
const SKEW_MS = 60_000;

/**
 * Split the stored IGDB key (Client ID and Client Secret joined by a newline).
 * @param {string|null|undefined} key
 * @returns {{ clientId: string, clientSecret: string } | null}
 */
export function igdbCredentials(key) {
  if (typeof key !== 'string') return null;
  const [clientId, clientSecret, ...rest] = key.split('\n').map((p) => p.trim());
  if (!clientId || !clientSecret || rest.length) return null;
  return { clientId, clientSecret };
}

/** A string literal for IGDB's query language: backslashes and quotes escaped, on one line. */
const literal = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`;
const line = (...parts) => parts.filter((p) => p !== null && p !== undefined && p !== '').join(' · ');

function toMatch(g) {
  const year = Number.isFinite(g.first_release_date) ? new Date(g.first_release_date * 1000).getUTCFullYear() : null;
  const companies = Array.isArray(g.involved_companies) ? g.involved_companies : [];
  const named = (flag) => companies.find((c) => c?.[flag] && c.company?.name)?.company.name ?? null;
  const publisher = named('publisher');
  const developer = named('developer');
  const system = [];
  for (const p of Array.isArray(g.platforms) ? g.platforms : []) {
    for (const n of [p?.name, p?.abbreviation]) if (n && !system.includes(n)) system.push(n);
  }
  const genre = (Array.isArray(g.genres) ? g.genres : []).map((x) => x?.name).filter(Boolean);
  const fields = {};
  if (year) fields.Year = year;
  if (publisher) fields.Publisher = publisher;
  if (developer) fields.Developer = developer;
  const lists = {};
  if (system.length) lists.System = system;
  if (genre.length) lists.Genre = genre;
  const abbrevs = (Array.isArray(g.platforms) ? g.platforms : []).map((p) => p?.abbreviation || p?.name).filter(Boolean);
  return {
    source: 'igdb',
    id: String(g.id),
    title: g.name,
    line: line(abbrevs.slice(0, 3).join(', '), year, publisher ?? developer),
    coverUrl: g.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : null,
    fields,
    lists,
    credit: { name: NAME, site: NAME, siteUrl: 'https://www.igdb.com', url: g.slug ? `https://www.igdb.com/games/${g.slug}` : 'https://www.igdb.com' },
  };
}

/**
 * Search games on IGDB. Needs a Twitch Client ID and Secret; the access token is
 * kept in memory until a minute before it expires.
 * @param {{ fetch?: typeof fetch, now?: () => number, timeoutMs?: number,
 *           credentials: () => ({ clientId: string, clientSecret: string } | null) }} opts
 */
export function createIgdb({ fetch, now = Date.now, timeoutMs, credentials }) {
  let token = null; // { value, expiresAt, clientId }

  async function getToken(c) {
    if (token && token.clientId === c.clientId && now() < token.expiresAt) return token.value;
    const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials' }).toString();
    let data;
    try {
      data = await getJson(TOKEN_URL, {
        fetch, timeoutMs, source: SOURCE, method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
    } catch (err) {
      if (err instanceof LookupError && [400, 401, 403].includes(err.status)) {
        throw new LookupError('The game database key on the Services screen was refused; check the Client ID and Client Secret.');
      }
      throw err;
    }
    if (!data || typeof data.access_token !== 'string' || !data.access_token) {
      throw new LookupError(`${SOURCE} sent something unexpected; try again or fill it in by hand.`);
    }
    const ttl = Number.isFinite(data.expires_in) ? data.expires_in * 1000 : 0;
    token = { value: data.access_token, expiresAt: now() + ttl - SKEW_MS, clientId: c.clientId };
    return token.value;
  }

  /**
   * @param {string} text
   * @param {{ system?: string }} [opts]
   * @returns {Promise<import('./http.js').Match[]>}
   */
  async function search(text, { system } = {}) {
    const c = credentials();
    if (!c) throw new LookupError('Add a game database (IGDB) key on the Services screen to search games by title.');
    let body = `search ${literal(text)}; fields ${FIELDS};`;
    if (system) body += ` where platforms.abbreviation = ${literal(system)} | platforms.name ~ *${literal(system)}*;`;
    body += ' limit 10;';
    let data;
    for (let attempt = 0; ; attempt++) {
      const value = await getToken(c);
      try {
        data = await getJson(GAMES_URL, {
          fetch, timeoutMs, source: SOURCE, method: 'POST', body,
          headers: { 'Client-ID': c.clientId, Authorization: `Bearer ${value}`, 'Content-Type': 'text/plain' },
        });
        break;
      } catch (err) {
        if (err instanceof LookupError && err.status === 401 && attempt === 0) { token = null; continue; }
        throw err;
      }
    }
    return (Array.isArray(data) ? data : []).filter((g) => g && g.name && g.id !== undefined).slice(0, 10).map(toMatch);
  }

  return { search };
}
