/**
 * A collection's items as spreadsheet rows, and back. Pure and browser-safe: the server
 * plans and applies an import with these, and the Mac page lists the columns with them.
 *
 * Columns: ID, the item's own columns, one per category list (paths like "5¢ > Buffalo",
 * several separated by ";"), one per field, the grade (company, grade, the companies'
 * extras, a note), video and links. Status is written but never read back.
 *
 * Import: a row with an ID updates that item, and only the columns in the file change (an
 * empty cell clears its value). A row without one is a new draft. Category paths the
 * collection lacks are offered as new choices. A row with a problem is an error with its
 * reasons; the other rows still go.
 * @module catalogs/csv-items
 */
import { validateItem, addChoice, MAX_CHOICE_LABEL } from './model.js';

const LEVELS = { public: 'Public', friends: 'Friends', private: 'Private' };
const PATH_SEP = '>';
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}¢]+/gu, ' ').trim();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Other names a column answers to when matching a file's headers. */
const ALIASES = {
  id: ['item id'],
  title: ['name', 'item', 'item name'],
  access: ['level', 'access', 'visibility', 'who can see'],
  rating: ['stars'],
  description: ['notes', 'about'],
  tags: ['tag', 'keywords'],
  links: ['link'],
};

/**
 * Every column a collection can export, in order, with unique headers.
 * @param {Object} design
 * @param {Record<string, {label: string, scale: string[], extras?: Array<{id: string, label: string, type: string}>}>} agencies
 * @returns {Array<{key: string, header: string, level: string, importable: boolean, type?: string}>}
 */
export function csvColumns(design, agencies) {
  const cols = [
    { key: 'id', header: 'ID' },
    { key: 'title', header: 'Title' },
    { key: 'status', header: 'Status', importable: false },
    { key: 'access', header: 'Who can see it' },
    { key: 'rating', header: 'Rating' },
    { key: 'description', header: 'Description' },
    { key: 'tags', header: 'Tags' },
    ...(design?.lists ?? []).map((l) => ({ key: `list:${l.id}`, header: l.label })),
    ...(design?.fields ?? []).map((f) => ({ key: `field:${f.id}`, header: f.label, level: f.level, type: f.type })),
  ];
  const g = design?.grading;
  if (g) {
    const extras = new Map();
    for (const a of g.agencies ?? []) for (const x of agencies?.[a]?.extras ?? []) if (!extras.has(x.id)) extras.set(x.id, x);
    cols.push(
      { key: 'grade.agency', header: 'Grading company', level: g.level },
      { key: 'grade.value', header: 'Grade', level: g.level },
      ...[...extras.values()].map((x) => ({ key: `grade.extra:${x.id}`, header: `Grade: ${x.label}`, level: g.level, type: x.type })),
      { key: 'grade.other', header: 'Grade note', level: g.level },
    );
  }
  cols.push({ key: 'video', header: 'Video' }, { key: 'links', header: 'Links' });
  const seen = new Set();
  return cols.map((c) => {
    let header = c.header || c.key;
    for (let n = 2; seen.has(header.toLowerCase()); n++) header = `${c.header} (${n})`;
    seen.add(header.toLowerCase());
    return { level: 'public', importable: true, ...c, header };
  });
}

// --- Export ---

function choicePath(design, listId, choiceId) {
  const list = design.lists.find((l) => l.id === listId);
  const walk = (choices, trail) => {
    for (const c of choices ?? []) {
      const here = [...trail, c.label];
      if (c.id === choiceId) return here;
      const inner = walk(c.children, here);
      if (inner) return inner;
    }
    return null;
  };
  return list ? walk(list.choices, []) : null;
}

const yesNo = (v) => (v === true ? 'yes' : v === false ? 'no' : '');

function cellOf(col, item, design, agencies) {
  const { key } = col;
  if (key === 'id') return item.id;
  if (key === 'title') return item.title ?? '';
  if (key === 'status') return item.status === 'published' ? 'Published' : 'Draft';
  if (key === 'access') return LEVELS[item.access] ?? 'Public';
  if (key === 'rating') return item.rating == null ? '' : String(item.rating);
  if (key === 'description') return item.description ?? '';
  if (key === 'tags') return (item.tags ?? []).join(', ');
  if (key === 'video') return item.video ?? '';
  if (key === 'links') return (item.links ?? []).map((l) => (l.label ? `${l.label} | ${l.url}` : l.url)).join('\n');
  if (key.startsWith('list:')) {
    const listId = key.slice(5);
    return (item.categories?.[listId] ?? []).map((id) => choicePath(design, listId, id)).filter(Boolean)
      .map((p) => p.join(` ${PATH_SEP} `)).join('; ');
  }
  if (key.startsWith('field:')) {
    const v = item.fields?.[key.slice(6)];
    if (v == null) return '';
    return typeof v === 'boolean' ? yesNo(v) : String(v);
  }
  const g = item.grade;
  if (!g) return '';
  if (key === 'grade.agency') return agencies?.[g.agency]?.label ?? g.agency ?? '';
  if (key === 'grade.value') return g.value ?? '';
  if (key === 'grade.other') return g.other ?? '';
  if (key.startsWith('grade.extra:')) {
    const v = g.extras?.[key.slice(12)];
    if (v == null) return '';
    return typeof v === 'boolean' ? yesNo(v) : String(v);
  }
  return '';
}

/**
 * The header row, then a row per item, for the columns named by `keys` (in that order).
 * @returns {string[][]}
 */
export function exportRows({ design, items, agencies, keys }) {
  const all = csvColumns(design, agencies);
  const cols = (keys ?? all.map((c) => c.key)).map((k) => all.find((c) => c.key === k)).filter(Boolean);
  return [cols.map((c) => c.header), ...items.map((it) => cols.map((c) => cellOf(c, it, design, agencies)))];
}

// --- Import ---

/**
 * The column each header most likely is (null: not imported). Each column is used once.
 * @param {string[]} headers
 * @param {ReturnType<typeof csvColumns>} columns
 * @returns {Array<string|null>}
 */
export function autoMapping(headers, columns) {
  const used = new Set();
  const importable = columns.filter((c) => c.importable);
  return headers.map((h) => {
    const n = norm(h);
    if (!n) return null;
    const hit = importable.find((c) => !used.has(c.key) && norm(c.header) === n)
      ?? importable.find((c) => !used.has(c.key) && (ALIASES[c.key] ?? []).includes(n));
    if (!hit) return null;
    used.add(hit.key);
    return hit.key;
  });
}

/**
 * "1,909" and (money) "$1,200.50" as numbers, and a decimal comma ("12,50", "1,5") as one;
 * null when it is not a number.
 */
function parseNumber(s, money) {
  let t = s.replace(/\s/g, '');
  t = /^-?[$£€¥]?\d+,\d{1,2}$/.test(t) ? t.replace(',', '.') : t.replace(/,/g, '');
  if (money) t = t.replace(/^(-?)[$£€¥]/, '$1');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
}

const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;

/** YYYY-MM-DD from "2024-05-01", or a slash date read in `order` ('mdy' or 'dmy'); null if not a date. */
function parseDate(s, order = 'mdy') {
  let y; let m; let d;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (hit) [, y, m, d] = hit.map(Number);
  else if ((hit = SLASH_DATE.exec(s))) {
    [, m, d, y] = hit.map(Number);
    if (order === 'dmy') [m, d] = [d, m];
    if (hit[3].length === 2) y += y < 70 ? 2000 : 1900;
  } else return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const TRUE = new Set(['yes', 'y', 'true', '1', 'x']);
const FALSE = new Set(['no', 'n', 'false', '0']);
const parseBool = (s) => (TRUE.has(s.toLowerCase()) ? true : FALSE.has(s.toLowerCase()) ? false : null);

const isHttp = (s) => {
  try { return /^https?:$/.test(new URL(s).protocol); } catch { return false; }
};

/** A typed value from a cell ('' gives null), or `{ error }`. */
function typed(type, s, label, options, order) {
  if (s === '') return { value: null };
  switch (type) {
    case 'number': case 'money': {
      const n = parseNumber(s, type === 'money');
      return n == null ? { error: `${label}: "${s}" is not a number` } : { value: n };
    }
    case 'date': {
      const d = parseDate(s, order);
      return d ? { value: d } : { error: `${label}: "${s}" is not a date (use YYYY-MM-DD)` };
    }
    case 'bool': {
      const b = parseBool(s);
      return b == null ? { error: `${label}: "${s}" is not yes or no` } : { value: b };
    }
    case 'choice': {
      const hit = (options ?? []).find((o) => o.toLowerCase() === s.toLowerCase());
      return hit ? { value: hit } : { error: `${label}: "${s}" is not one of ${(options ?? []).join(', ')}` };
    }
    default: return { value: s };
  }
}

function findPathIds(list, labels) {
  const ids = [];
  let choices = list.choices ?? [];
  for (const label of labels) {
    const hit = choices.find((c) => c.label.toLowerCase() === label.toLowerCase());
    if (!hit) return { ids, missing: true };
    ids.push(hit.id);
    choices = hit.children ?? [];
  }
  return { ids, missing: false };
}

/** "Label | https://…", a bare address, or "Label | " (a label kept without one, as the editor allows). */
function parseLink(raw) {
  const bar = raw.lastIndexOf('|');
  const label = bar >= 0 ? raw.slice(0, bar).trim() : '';
  const url = (bar >= 0 ? raw.slice(bar + 1) : raw).trim();
  if (url ? !isHttp(url) : !label) return null;
  return { label, url };
}

/** One link per line; or, on one line, links separated by ";" when every piece is one, else a single link. */
function parseLinks(s) {
  const pieces = (t) => t.map((p) => p.trim()).filter(Boolean);
  const parts = s.includes('\n') ? pieces(s.split('\n'))
    : pieces(s.split(';')).every((p) => parseLink(p)) ? pieces(s.split(';')) : pieces([s]);
  const links = [];
  for (const raw of parts) {
    const link = parseLink(raw);
    if (!link) return { error: `Links: "${raw}" is not an http(s) link` };
    links.push(link);
  }
  return { value: links };
}

/** The labels' choice ids, or a single label's one match anywhere in the list. */
function resolvePath(list, labels) {
  const found = findPathIds(list, labels);
  if (!found.missing || labels.length !== 1) return found;
  const hits = [];
  const walk = (choices) => { for (const c of choices ?? []) { if (c.label.toLowerCase() === labels[0].toLowerCase()) hits.push(c.id); walk(c.children); } };
  walk(list.choices);
  return hits.length === 1 ? { ids: hits, missing: false } : found;
}

const canonGrade = (g) => (g ? {
  agency: g.agency, value: g.value ?? '', other: g.other ?? '',
  extras: Object.fromEntries(Object.entries(g.extras ?? {}).filter(([, v]) => v != null && v !== '').sort(([a], [b]) => a.localeCompare(b))),
} : null);

/**
 * What importing `rows` would do. Nothing is written.
 * @param {{ design: Object, items: Object[], agencies: Object, rows: string[][],
 *   mapping: Array<string|null>, createChoices?: boolean }} input
 * @returns {{ problems: string[], notes: string[], rows: Array<{row: number, action: 'create'|'update'|'same'|'error', id?: string, published?: boolean,
 *   title: string, changes: string[], errors: string[], warnings: string[], values: Object}>,
 *   newChoices: Array<{listId: string, listLabel: string, path: string[]}>,
 *   counts: {create: number, update: number, same: number, error: number}}}
 */
export function planImport({ design, items, agencies, rows, mapping, createChoices = true }) {
  const columns = csvColumns(design, agencies);
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const headers = rows[0] ?? [];
  const map = headers.map((_, i) => mapping?.[i] ?? null);
  const counts = { create: 0, update: 0, same: 0, error: 0 };
  const problems = [];
  const seen = new Map();
  map.forEach((key, i) => {
    if (key == null) return;
    const col = byKey.get(key);
    if (!col) problems.push(`Column "${headers[i]}" is matched to something this collection doesn’t have.`);
    else if (!col.importable) problems.push(`${col.header} can’t be imported; it is set by publishing.`);
    else if (seen.has(key)) problems.push(`“${col.header}” is chosen twice, for "${headers[seen.get(key)]}" and "${headers[i]}".`);
    else seen.set(key, i);
  });
  if (!map.some((k) => k != null)) problems.push('No columns match this collection’s. Choose what each column is.');
  if (rows.length < 2) problems.push('The file has no rows below its header.');
  if (problems.length) return { problems, notes: [], rows: [], newChoices: [], counts };

  const itemsById = new Map(items.map((it) => [it.id, it]));
  const idRows = new Map();
  const newChoices = new Map();
  const at = (cells, key) => (seen.has(key) ? String(cells[seen.get(key)] ?? '') : undefined);
  const has = (key) => seen.has(key);
  const gradeKeys = [...seen.keys()].filter((k) => k.startsWith('grade.'));
  const titles = new Set(items.map((it) => String(it.title ?? '').trim().toLowerCase()));

  // Slash dates: a column is day/month when some date has a first part over 12, else month/day.
  const notes = [];
  const dateOrder = new Map();
  for (const [key, i] of seen) {
    const f = key.startsWith('field:') && design.fields.find((x) => x.id === key.slice(6));
    if (f?.type !== 'date') continue;
    const slash = rows.slice(1).map((r) => SLASH_DATE.exec(String(r[i] ?? '').trim())).filter(Boolean);
    if (!slash.length) continue;
    const dmy = slash.some((h) => Number(h[1]) > 12) && !slash.some((h) => Number(h[2]) > 12);
    dateOrder.set(key, dmy ? 'dmy' : 'mdy');
    const header = byKey.get(key).header;
    if (dmy) notes.push(`Dates in \u201c${header}\u201d are read as day/month (${slash[0][0]} is day ${Number(slash[0][1])} of month ${Number(slash[0][2])}).`);
    else if (!slash.some((h) => Number(h[2]) > 12)) notes.push(`Dates in \u201c${header}\u201d like ${slash[0][0]} are read as month/day. If they are day/month, change them to YYYY-MM-DD first.`);
  }

  const planned = rows.slice(1).map((cells, i) => {
    const row = cells.line ?? i + 2;
    const rowChoices = [];
    const errors = [];
    const warnings = [];
    const idCell = (at(cells, 'id') ?? '').trim();
    let cur = null;
    if (idCell) {
      cur = itemsById.get(idCell);
      if (!cur) errors.push(`No item with ID "${idCell}" in this collection.`);
      else if (idRows.has(idCell)) { errors.push(`ID "${idCell}" is also on row ${idRows.get(idCell)}.`); cur = null; }
      else idRows.set(idCell, row);
    }
    const base = cur ?? {
      title: '', access: 'public', rating: null, description: '', video: '', links: [], tags: [],
      categories: {}, grade: null, fields: {}, photos: [],
    };
    const next = { ...base, fields: { ...(base.fields ?? {}) }, categories: { ...(base.categories ?? {}) } };
    const changed = new Set();
    const set = (prop, value, header) => {
      if (!same(base[prop] ?? null, value ?? null)) changed.add(header);
      next[prop] = value;
    };

    for (const [key] of seen) {
      const col = byKey.get(key);
      const raw = at(cells, key);
      const kept = raw.replace(/\r\n?/g, '\n');
      const textField = key.startsWith('field:') && design.fields.find((x) => x.id === key.slice(6))?.type === 'text';
      // Description and text fields keep their spacing (a blank cell is still empty); the rest are trimmed.
      const s = key === 'description' || textField ? (kept.trim() ? kept : '') : raw.trim();
      if (key === 'id' || key.startsWith('grade.')) continue;
      if (key === 'title') set('title', s, col.header);
      else if (key === 'access') {
        const level = s === '' ? 'public' : Object.keys(LEVELS).find((l) => l === s.toLowerCase());
        if (!level) errors.push(`${col.header}: "${s}" is not Public, Friends or Private`);
        else set('access', level, col.header);
      } else if (key === 'rating') {
        const n = s === '' ? null : Number(s);
        if (n !== null && Number.isNaN(n)) errors.push(`Rating: "${s}" is not a number from 1 to 5`);
        else set('rating', n, col.header);
      } else if (key === 'description') set('description', s, col.header);
      else if (key === 'tags') set('tags', [...new Set(s.split(',').map((t) => t.trim()).filter(Boolean))], col.header);
      else if (key === 'video') {
        // What an export wrote for this item comes back as it was, checked or not.
        if (s === (base.video ?? '')) continue;
        if (s && !isHttp(s)) errors.push(`Video: "${s}" is not an http(s) link`);
        else set('video', s, col.header);
      } else if (key === 'links') {
        if (kept.trim() === cellOf(col, base, design, agencies).trim()) continue;
        const out = parseLinks(s);
        if (out.error) errors.push(out.error); else set('links', out.value, col.header);
      } else if (key.startsWith('list:')) {
        const listId = key.slice(5);
        const list = design.lists.find((l) => l.id === listId);
        const ids = [];
        let pending = false;
        for (const path of s.split(';').map((p) => p.trim()).filter(Boolean)) {
          const labels = path.split(PATH_SEP).map((p) => p.trim()).filter(Boolean);
          if (!labels.length) continue;
          const found = resolvePath(list, labels);
          if (!found.missing) { if (!ids.includes(found.ids.at(-1))) ids.push(found.ids.at(-1)); continue; }
          const long = labels.find((l) => l.length > MAX_CHOICE_LABEL);
          if (long) { errors.push(`${col.header}: "${long.slice(0, 20)}…" is longer than ${MAX_CHOICE_LABEL} characters`); continue; }
          if (!createChoices) { warnings.push(`Not in ${col.header}, left off: ${labels.join(' > ')}`); continue; }
          rowChoices.push({ listId, listLabel: list.label, path: labels });
          pending = true;
        }
        const before = base.categories?.[listId] ?? [];
        // A cell with names in it where none matched (and none will be added) leaves the item as it was.
        if (s && !ids.length && !pending) {
          warnings.push(`Nothing in \u201c${col.header}\u201d matched, so it is left as it was.`);
          continue;
        }
        if (pending || !same([...before].sort(), [...ids].sort())) changed.add(col.header);
        if (ids.length) next.categories[listId] = ids; else delete next.categories[listId];
      } else if (key.startsWith('field:')) {
        const id = key.slice(6);
        const f = design.fields.find((x) => x.id === id);
        const out = typed(f.type, s, col.header, f.options, dateOrder.get(key));
        if (out.error) { errors.push(out.error); continue; }
        if (!same(base.fields?.[id] ?? null, out.value)) changed.add(col.header);
        if (out.value == null) delete next.fields[id]; else next.fields[id] = out.value;
      }
    }

    if (gradeKeys.length) {
      const old = base.grade ?? null;
      const agencyCell = has('grade.agency') ? at(cells, 'grade.agency').trim() : null;
      let agency = old?.agency ?? null;
      if (agencyCell !== null) {
        agency = null;
        if (agencyCell) {
          // By id ("pcgs"), name ("Beckett (BGS)") or the short name in brackets ("BGS").
          const names = (id, a) => [id, a.label, ...(/\(([^)]+)\)/.exec(a.label)?.slice(1) ?? [])].map(norm);
          const hit = Object.entries(agencies ?? {}).find(([id, a]) => names(id, a).includes(norm(agencyCell)));
          if (!hit || !(design.grading?.agencies ?? []).includes(hit[0])) errors.push(`Grading company "${agencyCell}" isn’t one this collection uses`);
          else agency = hit[0];
        }
      }
      const scale = agency ? agencies[agency]?.scale ?? [] : [];
      let value = old?.agency === agency ? old?.value ?? '' : '';
      if (has('grade.value')) {
        const v = at(cells, 'grade.value').trim();
        value = '';
        if (v) {
          const hit = scale.find((x) => x.toLowerCase() === v.toLowerCase() || (Number.isFinite(Number(x)) && Number(x) === Number(v)));
          if (!agency) {
            if (!errors.some((e) => e.startsWith('Grading company'))) errors.push('Grade needs a grading company');
          } else if (!hit) errors.push(`Grade "${v}" isn’t on the ${agencies[agency].label} scale`);
          else value = hit;
        }
      }
      const other = has('grade.other') ? at(cells, 'grade.other').trim() : old?.other ?? '';
      const extras = {};
      for (const x of agency ? agencies[agency]?.extras ?? [] : []) {
        const k = `grade.extra:${x.id}`;
        if (!has(k)) { if (old?.agency === agency && old?.extras?.[x.id] != null) extras[x.id] = old.extras[x.id]; continue; }
        const out = typed(x.type, at(cells, k).trim(), byKey.get(k).header);
        if (out.error) errors.push(out.error); else if (out.value != null) extras[x.id] = out.value;
      }
      if (!agency && other && !errors.some((e) => e.startsWith('Grading company'))) errors.push('Grade note needs a grading company');
      const grade = agency ? { agency, value, extras, other } : null;
      if (!same(canonGrade(old), canonGrade(grade))) changed.add('Grade');
      next.grade = grade;
    }

    for (const e of validateItem(next, design)) if (!errors.some((x) => x.startsWith(e.split(':')[0]))) errors.push(e);

    const values = {};
    const props = ['title', 'access', 'rating', 'description', 'tags', 'video', 'links', 'categories', 'fields', 'grade'];
    if (cur) { for (const p of props) if (!same(base[p] ?? null, next[p] ?? null)) values[p] = next[p]; }
    else for (const p of props) values[p] = next[p];
    const action = errors.length ? 'error' : !cur ? 'create' : changed.size ? 'update' : 'same';
    // New categories come only from rows that will be imported.
    if (action === 'create' || action === 'update') {
      for (const c of rowChoices) {
        const k = `${c.listId}\n${c.path.map((l) => l.toLowerCase()).join('\n')}`;
        if (!newChoices.has(k)) newChoices.set(k, c);
      }
    }
    if (action === 'create' && titles.has(String(next.title).trim().toLowerCase())) {
      warnings.push(`An item called \u201c${next.title}\u201d already exists; this adds another. To update it instead, keep the ID column.`);
    }
    counts[action]++;
    return { row, action, ...(cur && { id: cur.id, published: cur.status === 'published' }), title: next.title || base.title || '', changes: [...changed], errors, warnings, values };
  });
  return { problems, notes, rows: planned, newChoices: [...newChoices.values()], counts };
}

/**
 * Add each path's missing choices to its list (an existing prefix is reused, by label, any case).
 * @returns {Object} the new design
 */
export function addChoicePaths(design, newChoices) {
  let next = design;
  for (const { listId, path } of newChoices) {
    let parent = null;
    let choices = next.lists.find((l) => l.id === listId)?.choices;
    if (!choices) continue;
    for (const label of path) {
      const hit = choices.find((c) => c.label.toLowerCase() === label.toLowerCase());
      if (hit) { parent = hit.id; choices = hit.children ?? []; continue; }
      const made = addChoice(next, listId, parent, label);
      next = made.design;
      parent = made.id;
      choices = [];
    }
  }
  return next;
}
