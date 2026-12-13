/**
 * The phone capture page's pure parts (no DOM), so they can be tested in Node.
 * @module phone/capture-model
 */

const RANK = { public: 0, friends: 1, private: 2 };

/**
 * The level an item's photos are uploaded at: the higher of the item's own and
 * its collection's (a new item asks for nothing of its own: 'public').
 * @param {string|undefined} itemAccess
 * @param {string|undefined} catalogAccess
 */
export function effectiveAccess(itemAccess = 'public', catalogAccess = 'public') {
  const level = (x) => (Object.hasOwn(RANK, x) ? x : 'private'); // unknown counts as private
  const a = level(itemAccess);
  const b = level(catalogAccess);
  return RANK[a] >= RANK[b] ? a : b;
}

/**
 * A list's choices as [id, "Parent › Child"] pairs, parents first.
 * @param {{ id: string, label: string, children?: any[] }[]} choices
 * @returns {[string, string][]}
 */
export function flattenChoices(choices, trail = []) {
  const out = [];
  for (const c of choices ?? []) {
    const path = [...trail, c.label];
    out.push([c.id, path.join(' › ')]);
    out.push(...flattenChoices(c.children, path));
  }
  return out;
}

/**
 * The route in the page's hash.
 * @param {string} hash e.g. `#/s/site/c/cat_1/i/item_2`
 * @returns {{ view: 'sites'|'catalogs'|'items'|'new'|'item', siteId?: string, catalogId?: string, itemId?: string }}
 */
export function parseRoute(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] !== 's' || !parts[1]) return { view: 'sites' };
  const siteId = parts[1];
  if (parts[2] !== 'c' || !parts[3]) return { view: 'catalogs', siteId };
  const catalogId = parts[3];
  if (parts[4] === 'new') return { view: 'new', siteId, catalogId };
  if (parts[4] === 'i' && parts[5]) return { view: 'item', siteId, catalogId, itemId: parts[5] };
  return { view: 'items', siteId, catalogId };
}

/** The hash for a route. */
export function routeHash({ siteId, catalogId, itemId, view } = {}) {
  const e = encodeURIComponent;
  if (!siteId) return '#/';
  if (!catalogId) return `#/s/${e(siteId)}`;
  if (view === 'new') return `#/s/${e(siteId)}/c/${e(catalogId)}/new`;
  if (itemId) return `#/s/${e(siteId)}/c/${e(catalogId)}/i/${e(itemId)}`;
  return `#/s/${e(siteId)}/c/${e(catalogId)}`;
}

/**
 * A title for an item saved without one, so a quick capture still saves.
 * @param {Date} date
 */
export function defaultTitle(date = new Date()) {
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `Phone capture, ${day} ${time}`;
}

/**
 * A field's value as the server takes it, from what was typed; undefined drops it.
 * @param {{ type: string }} field
 * @param {string} raw
 */
export function fieldValue(field, raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return undefined;
  switch (field.type) {
    case 'number':
    case 'money': {
      const n = Number(s.replace(/[$,\s]/g, ''));
      return Number.isFinite(n) ? n : s; // the server names a bad number
    }
    case 'bool': return s === 'yes' ? true : s === 'no' ? false : undefined;
    default: return s;
  }
}

/** A stored field value as an input shows it. */
export function fieldText(field, value) {
  if (value === undefined || value === null) return '';
  if (field.type === 'bool') return value === true ? 'yes' : value === false ? 'no' : '';
  return String(value);
}

/**
 * The item as the phone sends it: only what the phone edits, so a save never
 * touches links, video, access or the address set on the Mac.
 * @param {object} draft
 * @param {Date} [now]
 */
export function itemBody(draft, now = new Date()) {
  const fields = {};
  for (const [id, v] of Object.entries(draft.fields || {})) if (v !== undefined && v !== '') fields[id] = v;
  const categories = {};
  for (const [id, list] of Object.entries(draft.categories || {})) if (list?.length) categories[id] = list;
  const photos = (draft.photos || []).map((p) => ({ ...p }));
  if (photos.length && !photos.some((p) => p.main)) photos[0].main = true;
  return {
    title: String(draft.title || '').trim() || defaultTitle(now),
    photos,
    categories,
    fields,
    tags: [...new Set((draft.tags || []).map((t) => String(t).trim()).filter(Boolean))],
    rating: draft.rating ?? null,
    description: draft.description || '',
    grade: draft.grade?.agency ? draft.grade : null,
  };
}

/**
 * Items newest first, filtered by a search over title and tags.
 * @param {object[]} items
 * @param {string} query
 */
export function findItems(items, query) {
  const q = String(query || '').trim().toLowerCase();
  const sorted = [...items].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  if (!q) return sorted;
  return sorted.filter((i) => [i.title, ...(i.tags || [])].some((t) => String(t).toLowerCase().includes(q)));
}

/** A name for this phone from its browser, offered when pairing. */
export function guessPhoneName(userAgent = '') {
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/Android/.test(userAgent)) return 'Android phone';
  return 'Phone';
}

/**
 * The form POST /media takes for one photo from the phone.
 * @param {File} file
 * @param {string} access
 * @param {object} [credit] the source's credit, when the photo is a looked-up cover
 * @param {string} [alt] the photo's alt text
 * @returns {FormData}
 */
export function photoForm(file, access, credit, alt) {
  const form = new FormData();
  form.append('file', file, file.name || 'photo.jpg');
  form.append('access', access);
  if (credit) form.append('credit', JSON.stringify(credit));
  if (alt) form.append('alt', alt);
  return form;
}
