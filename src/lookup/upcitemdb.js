import { getJson, LookupError } from './http.js';

const SOURCE = 'UPCitemdb';
const LIMIT_MESSAGE = 'The free barcode lookup has run out for today; search by title instead.';

/**
 * Look a game up by its UPC (12 digits) or EAN (13 digits) with the free trial endpoint.
 * @param {string} code
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<{ name: string, imageUrl: string|null } | null>}
 */
export async function gameByUpc(code, { fetch, timeoutMs } = {}) {
  if (!/^\d{12,13}$/.test(String(code))) return null;
  let data;
  try {
    data = await getJson(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`, { fetch, timeoutMs, source: SOURCE });
  } catch (err) {
    if (err instanceof LookupError && err.status === 429) throw new LookupError(LIMIT_MESSAGE);
    throw err;
  }
  if (data?.code === 'EXCEED_LIMIT' || data?.code === 'TOO_FAST') throw new LookupError(LIMIT_MESSAGE);
  const item = Array.isArray(data?.items) ? data.items[0] : null;
  if (!item || !item.title) return null;
  const image = Array.isArray(item.images) ? item.images.find((u) => typeof u === 'string' && /^https?:\/\//.test(u)) : null;
  return { name: String(item.title), imageUrl: image ?? null };
}
