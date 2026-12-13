import { LookupError, getBytes } from './http.js';
import { classifyQuery } from './codes.js';
import { readBarcode } from './barcode.js';
import { bookByIsbn, searchBooks } from './open-library.js';
import { gameByUpc } from './upcitemdb.js';
import { cleanProductName } from './game-names.js';
import { createIgdb, igdbCredentials } from './igdb.js';
import { serviceKey, readServices } from '../services/store.js';
import { inspectFile, isHeic } from '../media/inspect.js';
import { MAX_BYTES } from '../media/limits.js';
import { isSafeCoverUrl } from './hosts.js';

const COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const TTL_MS = 30 * 60_000;
const NEEDS_INPUT = 'Type an ISBN, barcode or title, or scan a barcode.';
const NO_BARCODE = "Couldn't read a barcode in that photo. Try again closer, in good light, or type the number.";
const NOT_A_BOOK = 'No book has that barcode; try the ISBN (it starts 978 or 979).';
const NO_KEY_NOTE = 'Add a game database (IGDB) key on the Services screen for system, genre, publisher and year.';
const OFF_NOTE = 'Turn on the game database on the Services screen for system, genre, publisher and year.';
const HEIC = "That photo is in HEIC, which can't be read here. On the phone use Scan barcode; on the Mac, export the photo as JPEG first.";
const PLAIN_NAME = { openlibrary: 'Open Library', upcitemdb: 'The barcode lookup', igdb: 'The game database' };
const NOTHING = 'Nothing found for that barcode; try the title.';

/** A match without its remote cover URL, as the screens and phone see it. */
function publicMatch({ coverUrl, ...rest }) {
  return structuredClone({ ...rest, hasCover: Boolean(coverUrl) });
}

/**
 * The lookup service: books and games, with a 30 minute memory of what it found.
 * @param {{ env?: NodeJS.ProcessEnv, fetch?: typeof fetch, now?: () => number, timeoutMs?: number }} [opts]
 */
export function createLookup({ env = process.env, fetch = globalThis.fetch, now = Date.now, timeoutMs = 8000, lookupHost } = {}) {
  const opts = { fetch, timeoutMs };
  const isOn = (id) => readServices(env)[id]?.enabled !== false;
  const needOn = (id) => { if (!isOn(id)) throw new LookupError(`${PLAIN_NAME[id]} is turned off on the Services screen.`, undefined, 'input'); };
  // A game database that is switched off is the same as one with no key.
  const credentials = () => (isOn('igdb') ? igdbCredentials(serviceKey('igdb', env)) : null);
  const igdb = createIgdb({ fetch, now, timeoutMs, credentials });
  const results = new Map(); // query key -> { at, matches, note }
  const matchesById = new Map(); // source|id -> { at, match }

  const fresh = (entry) => entry && now() - entry.at < TTL_MS;
  function sweep() {
    for (const m of [results, matchesById]) for (const [k, v] of m) if (!fresh(v)) m.delete(k);
  }
  function remember(matches) {
    const at = now();
    for (const m of matches) matchesById.set(`${m.source}|${m.id}`, { at, match: m });
  }

  async function books(c) {
    if (c.kind === 'isbn') return { matches: await bookByIsbn(c.isbn13, opts) };
    if (c.kind === 'upc') return { matches: [], note: NOT_A_BOOK };
    return { matches: await searchBooks(c.text, opts) };
  }

  async function games(c) {
    if (c.kind === 'title') {
      // "Zelda NES": narrow by the system the words name; if that finds nothing, try the words as typed.
      const { query, system } = cleanProductName(c.text);
      if (system && query) {
        const narrowed = await igdb.search(query, { system });
        if (narrowed.length) return { matches: narrowed };
      }
      return { matches: await igdb.search(c.text) };
    }
    const code = c.kind === 'isbn' ? c.isbn13 : c.code;
    const product = await gameByUpc(code, opts);
    if (!product) return { matches: [], note: NOTHING };
    const { query, system } = cleanProductName(product.name);
    const hasKey = Boolean(credentials());
    if (hasKey && query) {
      try {
        const found = await igdb.search(query, system ? { system } : {});
        if (found.length) return { matches: found };
      } catch (err) {
        if (!(err instanceof LookupError)) throw err; // IGDB trouble: fall back to the barcode's own answer
      }
    }
    const match = {
      source: 'upcitemdb',
      id: code,
      title: product.name,
      line: system ?? '',
      coverUrl: product.imageUrl,
      fields: {},
      lists: {},
      credit: { name: product.name, site: 'UPCitemdb', siteUrl: 'https://www.upcitemdb.com', url: `https://www.upcitemdb.com/upc/${code}` },
    };
    return hasKey ? { matches: [match] } : { matches: [match], note: isOn('igdb') ? NO_KEY_NOTE : OFF_NOTE };
  }

  /**
   * @param {'books'|'games'} kind
   * @param {{ query?: string, image?: Uint8Array }} input exactly one
   */
  async function find(kind, { query, image } = {}) {
    const hasQuery = typeof query === 'string' && query.trim() !== '';
    const hasImage = image instanceof Uint8Array && image.length > 0;
    if (hasQuery === hasImage) throw new LookupError(NEEDS_INPUT, undefined, 'input');
    let text = query;
    if (hasImage) {
      if (isHeic(image)) throw new LookupError(HEIC, undefined, 'input');
      text = await readBarcode(image);
      if (!text) throw new LookupError(NO_BARCODE, undefined, 'input');
    }
    const c = classifyQuery(text);
    if (c.kind === 'bad') throw new LookupError(c.message, undefined, 'input');
    if (kind === 'games') needOn(c.kind === 'title' ? 'igdb' : 'upcitemdb');
    else if (c.kind !== 'upc') needOn('openlibrary');
    const norm = (c.kind === 'isbn' ? c.isbn13 : c.kind === 'upc' ? c.code : c.text).toLowerCase().replace(/\s+/g, ' ').trim();
    const key = `${kind}|${credentials() ? 'k' : '-'}|${c.kind}|${norm}`;
    sweep();
    let hit = results.get(key);
    if (!fresh(hit)) {
      const out = kind === 'games' ? await games(c) : await books(c);
      remember(out.matches);
      hit = { at: now(), ...out };
      results.set(key, hit);
    }
    const out = { matches: hit.matches.map(publicMatch) };
    if (hit.note) out.note = hit.note;
    return out;
  }

  /**
   * The cover for a match this service produced. `{ expired: true }` when the match is
   * unknown or has aged out (look it up again); null when it is known but its cover
   * can't be fetched or isn't an image.
   */
  async function cover(source, id) {
    sweep();
    const entry = matchesById.get(`${source}|${id}`);
    if (!entry) return { expired: true };
    if (!entry.match.coverUrl) return null;
    let bytes;
    try {
      bytes = await getBytes(entry.match.coverUrl, { fetch, timeoutMs, source: entry.match.credit.site, maxBytes: MAX_BYTES, allow: (u) => isSafeCoverUrl(u, lookupHost) });
    } catch (err) {
      // A known match whose picture can't be fetched: the route says so in its own plain words.
      if (err instanceof LookupError) return null;
      throw err;
    }
    if (!bytes || bytes.length === 0) return null;
    const info = inspectFile(bytes, '');
    if (!info || !COVER_TYPES.has(info.mime)) return null;
    return { bytes, type: info.mime, credit: entry.match.credit };
  }

  return { find, cover };
}
