/**
 * A site's example files, read through the app's API (`GET /api/sites/<site>/examples`).
 * Only the app's editor (`?site=`) has them: without a site (`vp serve`) nothing is
 * available and nothing is fetched.
 *
 * @module editor/examples-client
 */

import { SITE, apiBase } from './site-context.js';
import { FILE_ATTRS, isExternalUrl } from '../../../src/schema/example-attrs.js';
import { exampleDisplay } from './blocks/example-display.js';

/** @param {string|null} [site] */
export const examplesAvailable = (site = SITE) => Boolean(site);

async function getJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Couldn't read the example (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * The site's example files: { roots, files: [{ address, size, mtime }], truncated }.
 * No site: nothing.
 * @param {string|null} [site]
 */
export async function listExamples(site = SITE) {
  if (!site) return { roots: [], files: [], truncated: false };
  return getJson(`${apiBase(site)}/examples`);
}

/**
 * One example file's { address, text, size, mtime }; null when it doesn't exist (404).
 * Other failures throw.
 * @param {string} address
 * @param {string|null} [site]
 */
export async function readExample(address, site = SITE) {
  if (!site) return null;
  try {
    return await getJson(`${apiBase(site)}/examples/file?path=${encodeURIComponent(address)}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

export { FILE_ATTRS, isExternalUrl };

/**
 * The display model for a block: reads the files it names (and, for a browser window's
 * `.js`, the site's list, to tell a Node example). Null when the block names no file or
 * there is no site. A file that can't be read shows that error; nothing is kept.
 * @param {string} tag
 * @param {Record<string, any>} attrs
 * @param {string|null} [site]
 */
export async function exampleModel(tag, attrs = {}, site = SITE) {
  const names = FILE_ATTRS[tag];
  if (!site || !names) return null;
  const addrs = [...new Set(names.map((n) => attrs[n]).filter((a) => typeof a === 'string' && a))];
  if (!addrs.length) return null;
  // A browser window on an external URL names no example file: nothing to read
  if (tag === 'browser-window' && isExternalUrl(addrs[0])) return exampleDisplay({ tag, attrs, files: {} });
  const files = {};
  await Promise.all(addrs.map(async (a) => {
    try { files[a] = await readExample(a, site); } catch (err) { files[a] = { error: err.message }; }
  }));
  let addresses;
  const missing = !files[addrs[0]] || files[addrs[0]].error;
  if (tag === 'browser-window' && ((/\.js$/i.test(addrs[0]) && files[addrs[0]]) || missing)) {
    try { addresses = (await listExamples(site)).files.map((f) => f.address); } catch { addresses = undefined; }
  }
  return exampleDisplay({ tag, attrs, files, addresses });
}
