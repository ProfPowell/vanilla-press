/**
 * The Collections routes on a site's router (internal name "catalog"): templates,
 * collections (create, read, update, delete), their choices and their items. Every
 * response is JSON. Status codes: 400 invalid input (`errors` lists validation
 * messages), 404 unknown collection/item/list, 409 a conflict with existing data
 * (slug taken, choice in use, published items block a delete, values a design removes or
 * items a more visible level widens, until confirmed), 422 a slug that is
 * locked because something was published. Publishing is a separate set of routes.
 *
 * @module app/catalog-routes
 */

import { sendJson } from '../server/router.js';
import { validAccess } from '../schema/content-schema.js';
import {
  ChoiceInUseError, addChoice, renameChoice, removeChoice, validateDesign, validateItem, isSlug,
  MAX_CHOICE_LABEL, siblingNamed, parentOf, slugify, uniqueSlug,
} from '../catalogs/model.js';
import { itemAddressProblem, pageTakenItemSlugs } from '../sync/page-addresses.js';
import { TEMPLATES, designFromTemplate } from '../catalogs/templates.js';
import { AGENCIES } from '../catalogs/grading.js';
import { removeCatalogFile } from '../sync/catalog-files.js';
import { publishCatalog } from './catalog-publish.js';
import { publishErrorResponse, PublishRejectedError } from './publish.js';
import {
  CatalogHasPublishedError, listCatalogs, getCatalog, createCatalog, updateCatalog, deleteCatalog,
  listItems, getItem, createItem, updateItem, deleteItem, usedTags, everPublished,
} from '../store/catalogs.js';
import { accessRank, higherAccess } from '../access/levels.js';
import { parseMultipart } from '../server/api.js';
import { lookupKind } from '../catalogs/lookup-fill.js';
import { LookupError } from '../lookup/http.js';
import { MAX_BYTES } from '../media/limits.js';
import { parseCsv, toCsv } from '../catalogs/csv.js';
import { csvColumns, exportRows, autoMapping, planImport, addChoicePaths } from '../catalogs/csv-items.js';

/** The most an import file may hold: characters of text, and rows below its header. */
const MAX_CSV_CHARS = 10 * 1024 * 1024;
const MAX_CSV_ROWS = 5000;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Item properties a client may set (status and publishing belong to the publish routes). */
const ITEM_KEYS = [
  'title', 'slug', 'access', 'rating', 'description', 'video', 'links', 'tags',
  'categories', 'grade', 'fields', 'photos',
];

/**
 * What a paired phone may set (phone.js marks its requests `req.vpPhone`): who can see
 * an item, its address, links and video stay with the Mac.
 */
export const PHONE_ITEM_KEYS = ['title', 'rating', 'description', 'tags', 'categories', 'grade', 'fields', 'photos'];
const itemKeys = (req) => (req.vpPhone ? PHONE_ITEM_KEYS : ITEM_KEYS);

class HttpError extends Error {
  constructor(status, message, body = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

/** Store errors that mean a conflict (409) or a locked slug (422); anything else is unexpected. */
function storeStatus(err) {
  if (err instanceof CatalogHasPublishedError) return 409;
  if (/already in use/.test(err.message)) return 409;
  if (/slug cannot change/.test(err.message)) return 422;
  return 0;
}

const hasValue = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

/** Every choice id in a list's tree. */
function choiceIds(choices, out = new Set()) {
  for (const c of choices ?? []) {
    out.add(c.id);
    choiceIds(c.children, out);
  }
  return out;
}

/**
 * What a new design takes away from the old one, as the items see it: the choice ids
 * removed (a removed list takes all its choices) and the field ids removed.
 */
function removals(oldDesign, newDesign) {
  const newLists = new Map(newDesign.lists.map((l) => [l.id, choiceIds(l.choices)]));
  const choices = new Map(); // listId -> removed choice ids
  for (const l of oldDesign.lists) {
    const kept = newLists.get(l.id) ?? new Set();
    const gone = [...choiceIds(l.choices)].filter((id) => !kept.has(id));
    if (gone.length) choices.set(l.id, new Set(gone));
  }
  const keptFields = new Set(newDesign.fields.map((f) => f.id));
  const fields = oldDesign.fields.map((f) => f.id).filter((id) => !keptFields.has(id));
  return { choices, fields };
}

/**
 * @param {{ add: Function }} router
 * @param {string} prefix - `/api/sites/<id>`
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   ws?: import('../workspace/workspace.js').Workspace,
 *   lookup?: ReturnType<typeof import('../lookup/index.js').createLookup>,
 *   publishing?: { run: (fn: Function) => Promise<any>, deps: () => Object, onBuilt?: () => void },
 * }} context - publishing: how the publish routes take the site's write lock (`run`) and
 *   the publishCatalog deps; without it (or ws) the publish routes are not mounted
 */
export function mountCatalogRoutes(router, prefix, { db, ws = null, publishing = null, lookup = null }) {
  const body = (req) => (isObj(req.body) ? req.body : {});

  const handle = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message, ...err.body });
      if (err instanceof ChoiceInUseError) return sendJson(res, 409, { error: err.message, count: err.count });
      const status = storeStatus(err);
      if (status) return sendJson(res, status, { error: err.message });
      console.error('Catalog error:', err);
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
    }
  };
  // Writes already wait for a running publish: the server queues them (isQueuedWrite),
  // so a handler must not take the write lock again.
  const write = handle;

  const need = (catalogId) => {
    const catalog = getCatalog(db, catalogId);
    if (!catalog) throw new HttpError(404, 'Collection not found');
    return catalog;
  };
  const needItem = (catalog, itemId) => {
    const item = getItem(db, itemId);
    if (!item || item.catalogId !== catalog.id) throw new HttpError(404, 'Item not found');
    return item;
  };
  const checkAccess = (access) => {
    if (access !== undefined && !validAccess.includes(access)) throw new HttpError(400, `Access must be one of: ${validAccess.join(', ')}`);
  };
  const needList = (catalog, listId) => {
    if (!catalog.design.lists.some((l) => l.id === listId)) throw new HttpError(404, 'List not found');
  };
  const needLabel = (label) => {
    if (typeof label !== 'string' || !label.trim()) throw new HttpError(400, 'A label is required');
    if (label.trim().length > MAX_CHOICE_LABEL) throw new HttpError(400, `Keep a category name to ${MAX_CHOICE_LABEL} characters`);
    return label.trim();
  };
  /** A slug the client gives must be what slugify produces: it becomes a path and a URL. */
  const checkSlug = (slug) => {
    if (slug !== undefined && !isSlug(slug)) {
      throw new HttpError(400, 'The address may use only lowercase letters, numbers and single hyphens (like "retro-games").');
    }
  };
  /** An item of a catalog in a section may not take an address a page uses (409). */
  const checkItemAddress = (catalog, slug) => {
    const problem = slug === undefined ? null : itemAddressProblem(ws?.siteDir ?? null, db, catalog, slug);
    if (problem) throw new HttpError(409, problem);
  };
  /** A section id (a lowercase id as in config/sections.json), or null for none. */
  const checkSection = (section) => {
    if (section !== undefined && section !== null && !(typeof section === 'string' && /^[a-z0-9-]+$/.test(section))) {
      throw new HttpError(400, 'The section must be an id of lowercase letters, numbers and hyphens, or null.');
    }
  };
  /** A collection as the API returns it: with whether its address is locked (anything ever published). */
  const withLock = (c) => c && { ...c, everPublished: everPublished(db, c.id) };
  const saveDesign = (catalog, design) => updateCatalog(db, catalog.id, { design });

  router.add('GET', `${prefix}/catalogs/templates`, handle((req, res) => {
    sendJson(res, 200, {
      templates: TEMPLATES.map(({ id, label, description }) => ({ id, label, description })),
      agencies: AGENCIES,
    });
  }));

  router.add('GET', `${prefix}/catalogs`, handle((req, res) => {
    const catalogs = listCatalogs(db).map((c) => {
      const items = listItems(db, c.id);
      return { ...withLock(c), itemCount: items.length, publishedCount: items.filter((i) => i.status === 'published').length };
    });
    sendJson(res, 200, { catalogs });
  }));

  router.add('POST', `${prefix}/catalogs`, write((req, res) => {
    const { title, template, access, description, section } = body(req);
    if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'A title is required');
    checkAccess(access);
    checkSection(section);
    let design;
    try {
      design = designFromTemplate(template);
    } catch {
      throw new HttpError(400, `Unknown template: ${template}`);
    }
    const catalog = createCatalog(db, {
      title: title.trim(), template, design, ...(access !== undefined && { access }),
      ...(typeof description === 'string' && { description }),
      ...(typeof section === 'string' && { section }),
    });
    sendJson(res, 201, catalog);
  }));

  router.add('GET', `${prefix}/catalogs/:id`, handle((req, res) => {
    sendJson(res, 200, withLock(need(req.params.id)));
  }));

  router.add('PUT', `${prefix}/catalogs/:id`, write((req, res) => {
    need(req.params.id);
    const patch = pick(body(req), ['title', 'description', 'access', 'slug', 'design', 'section']);
    if (patch.title !== undefined && (typeof patch.title !== 'string' || !patch.title.trim())) throw new HttpError(400, 'A title is required');
    checkSlug(patch.slug);
    checkAccess(patch.access);
    checkSection(patch.section);
    if (patch.design !== undefined) {
      const errors = validateDesign(patch.design);
      if (errors.length) throw new HttpError(400, 'The design is not valid', { errors });
    }
    const catalog = need(req.params.id);
    const items = listItems(db, catalog.id);
    // A more visible level widens every item that has no level of its own at or above the old
    // one (drafts too: they show once published). The caller confirms after seeing their titles.
    if (patch.access !== undefined && accessRank(patch.access) < accessRank(catalog.access) && body(req).confirmLowerLevel !== true) {
      const widened = items.filter((it) => accessRank(it.access) < accessRank(catalog.access))
        .map((it) => ({ id: it.id, title: it.title, access: higherAccess(patch.access, it.access) }));
      if (widened.length) {
        throw new HttpError(409, `These items will become more visible: ${widened.map((it) => it.title).join(', ')}.`, { items: widened });
      }
    }
    if (patch.design === undefined) return sendJson(res, 200, withLock(updateCatalog(db, req.params.id, patch)));
    const gone = removals(catalog.design, patch.design);
    // A choice or list that items still use cannot go: move the items first.
    const inUse = items.filter((it) => [...gone.choices].some(([listId, ids]) => (it.categories?.[listId] ?? []).some((c) => ids.has(c))));
    if (inUse.length) {
      throw new HttpError(409, `${inUse.length} item${inUse.length === 1 ? ' uses' : 's use'} a list or choice this design removes. Move them first.`, { count: inUse.length });
    }
    // Values the new design has no place for are dropped only when the caller confirms: a
    // removed field's values, and a grade whose company is no longer listed (or grading is
    // off). The 409 names every field with its count, and the graded items, before anything goes.
    const fieldsById = new Map(catalog.design.fields.map((f) => [f.id, f]));
    const withValues = gone.fields.map((id) => ({ id, label: fieldsById.get(id)?.label || id, items: items.filter((it) => hasValue(it.fields?.[id])) }))
      .filter((f) => f.items.length);
    const staleGrade = (it) => it.grade != null && !(patch.design.grading?.agencies ?? []).includes(it.grade.agency);
    const ungraded = items.filter(staleGrade);
    const affected = new Set([...withValues.flatMap((f) => f.items), ...ungraded].map((it) => it.id));
    if (affected.size && body(req).confirmDropValues !== true) {
      const parts = [
        ...withValues.map((f) => `${f.label} (${f.items.length})`),
        ...(ungraded.length ? [`grade (${ungraded.length})`] : []),
      ];
      throw new HttpError(409, `${affected.size} item${affected.size === 1 ? ' has' : 's have'} values this design removes: ${parts.join(', ')}.`, {
        count: affected.size,
        fields: withValues.map((f) => ({ id: f.id, label: f.label, count: f.items.length })),
        grades: ungraded.length,
      });
    }
    const saved = db.transaction(() => {
      for (const it of items) {
        const dropped = gone.fields.filter((f) => f in (it.fields ?? {}));
        const patchItem = {};
        if (dropped.length) patchItem.fields = Object.fromEntries(Object.entries(it.fields).filter(([k]) => !dropped.includes(k)));
        if (staleGrade(it)) patchItem.grade = null;
        if (Object.keys(patchItem).length) updateItem(db, it.id, patchItem);
      }
      return updateCatalog(db, catalog.id, patch);
    })();
    sendJson(res, 200, withLock(saved));
  }));

  router.add('DELETE', `${prefix}/catalogs/:id`, write((req, res) => {
    const catalog = need(req.params.id);
    deleteCatalog(db, req.params.id);
    if (ws?.contentDir) removeCatalogFile(ws, catalog.slug); // the next backup commits the removal
    res.writeHead(204);
    res.end();
  }));

  router.add('POST', `${prefix}/catalogs/:id/choices`, write((req, res) => {
    const catalog = need(req.params.id);
    const { listId, parentId = null, label } = body(req);
    needList(catalog, listId);
    const name = needLabel(label);
    // A name already there (any capitals) is that choice: the phone's "+ New…" picks it, no twin.
    const twin = siblingNamed(catalog.design, listId, parentId, name);
    if (twin) return sendJson(res, 200, { design: catalog.design, id: twin.id, existing: true });
    const { design, id } = addChoice(catalog.design, listId, parentId, name);
    saveDesign(catalog, design);
    sendJson(res, 200, { design, id });
  }));

  router.add('PUT', `${prefix}/catalogs/:id/choices/:choiceId`, write((req, res) => {
    const catalog = need(req.params.id);
    const { listId, label } = body(req);
    needList(catalog, listId);
    const name = needLabel(label);
    const twin = siblingNamed(catalog.design, listId, parentOf(catalog.design, listId, req.params.choiceId), name, req.params.choiceId);
    if (twin) throw new HttpError(409, `There is already a \u201c${twin.label}\u201d here. Use that one, or choose another name.`);
    const design = renameChoice(catalog.design, listId, req.params.choiceId, name);
    saveDesign(catalog, design);
    sendJson(res, 200, { design });
  }));

  router.add('DELETE', `${prefix}/catalogs/:id/choices/:choiceId`, write((req, res) => {
    const catalog = need(req.params.id);
    const { listId } = req.query;
    if (!listId) throw new HttpError(400, 'listId is required');
    needList(catalog, listId);
    const design = removeChoice(catalog.design, listId, req.params.choiceId, listItems(db, catalog.id));
    saveDesign(catalog, design);
    sendJson(res, 200, { design });
  }));

  router.add('GET', `${prefix}/catalogs/:id/items`, handle((req, res) => {
    const catalog = need(req.params.id);
    sendJson(res, 200, { items: listItems(db, catalog.id), tags: usedTags(db, catalog.id) });
  }));

  router.add('POST', `${prefix}/catalogs/:id/items`, write((req, res) => {
    const catalog = need(req.params.id);
    const partial = pick(body(req), itemKeys(req));
    checkSlug(partial.slug);
    checkItemAddress(catalog, partial.slug);
    // No slug given: from the title, past those the catalog's items and the section's pages use.
    if (partial.slug === undefined && catalog.section) {
      const taken = new Set([...listItems(db, catalog.id).map((i) => i.slug), ...pageTakenItemSlugs(ws?.siteDir ?? null, db, catalog)]);
      partial.slug = uniqueSlug(slugify(partial.title), taken);
    }
    // The item's own level is stored as given; what it shows at is the higher of that and
    // the collection's (effectiveLevel), so a collection made more public later takes its items along.
    checkAccess(partial.access);
    const errors = validateItem(partial, catalog.design, { untitledOk: !!lookupKind(catalog) });
    if (errors.length) throw new HttpError(400, 'The item is not valid', { errors });
    sendJson(res, 201, createItem(db, catalog.id, partial));
  }));

  router.add('GET', `${prefix}/catalogs/:id/items/:itemId`, handle((req, res) => {
    sendJson(res, 200, needItem(need(req.params.id), req.params.itemId));
  }));

  router.add('PUT', `${prefix}/catalogs/:id/items/:itemId`, write((req, res) => {
    const catalog = need(req.params.id);
    const cur = needItem(catalog, req.params.itemId);
    const patch = pick(body(req), itemKeys(req));
    checkSlug(patch.slug);
    if (patch.slug !== cur.slug) checkItemAddress(catalog, patch.slug);
    checkAccess(patch.access);
    const next = { ...cur, ...patch };
    const errors = validateItem(next, catalog.design, { untitledOk: !!lookupKind(catalog) && next.status !== 'published' });
    if (errors.length) throw new HttpError(400, 'The item is not valid', { errors });
    sendJson(res, 200, updateItem(db, cur.id, patch));
  }));

  router.add('DELETE', `${prefix}/catalogs/:id/items/:itemId`, write((req, res) => {
    const item = needItem(need(req.params.id), req.params.itemId);
    deleteItem(db, item.id);
    res.writeHead(204);
    res.end();
  }));

  // --- CSV: export, and import with a preview first ---

  router.add('GET', `${prefix}/catalogs/:id/export.csv`, handle((req, res) => {
    const catalog = need(req.params.id);
    const known = new Set(csvColumns(catalog.design, AGENCIES).map((c) => c.key));
    const keys = req.query.columns ? String(req.query.columns).split(',').filter((k) => known.has(k)) : undefined;
    const csv = toCsv(exportRows({ design: catalog.design, items: listItems(db, catalog.id), agencies: AGENCIES, keys }));
    const buf = Buffer.from(csv, 'utf8');
    const day = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${catalog.slug}-${day}.csv"`,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  }));

  /** The file's rows (400 unreadable, 413 too big) and the plan for it. */
  const readImport = (catalog, req, design = catalog.design) => {
    const { csv, mapping, createChoices } = body(req);
    if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'Choose a CSV file to import.');
    if (csv.length > MAX_CSV_CHARS) throw new HttpError(413, 'This file is too big to import (10 MB at most).');
    // U+FFFD: text that was not decoded right (a page reads non-UTF-8 itself; this is the backstop).
    if (csv.includes('\uFFFD')) throw new HttpError(400, 'Some characters in this file can\u2019t be read. Save it as \u201cCSV UTF-8\u201d and choose it again.');
    let rows;
    try { rows = parseCsv(csv); } catch (err) { throw new HttpError(400, `This file can’t be read as CSV: ${err.message}`); }
    if (rows.length - 1 > MAX_CSV_ROWS) throw new HttpError(413, `This file has ${rows.length - 1} rows; import ${MAX_CSV_ROWS} at most at a time.`);
    if (mapping != null && !(Array.isArray(mapping) && mapping.every((k) => k === null || typeof k === 'string'))) {
      throw new HttpError(400, 'mapping must be a list of column keys or null');
    }
    const columns = csvColumns(design, AGENCIES);
    const map = mapping ?? autoMapping(rows[0] ?? [], columns); // none given (or null): guess from the headers
    const plan = (d) => planImport({ design: d, items: listItems(db, catalog.id), agencies: AGENCIES, rows, mapping: map, createChoices: createChoices !== false });
    return { rows, columns, mapping: map, plan: plan(design), replan: plan };
  };

  router.add('POST', `${prefix}/catalogs/:id/import/preview`, handle((req, res) => {
    const catalog = need(req.params.id);
    const { rows, columns, mapping, plan } = readImport(catalog, req);
    const headers = rows[0] ?? [];
    sendJson(res, 200, {
      headers,
      mapping,
      samples: headers.map((_, i) => rows.slice(1, 4).map((r) => r[i] ?? '')),
      columns: columns.filter((c) => c.importable).map(({ key, header, level }) => ({ key, header, level })),
      plan,
    });
  }));

  router.add('POST', `${prefix}/catalogs/:id/import`, write((req, res) => {
    const catalog = need(req.params.id);
    const first = readImport(catalog, req);
    if (first.plan.problems.length) throw new HttpError(400, first.plan.problems[0], { problems: first.plan.problems });
    let design = catalog.design;
    let { plan } = first;
    if (plan.newChoices.length) {
      design = addChoicePaths(design, plan.newChoices);
      const errors = validateDesign(design);
      if (errors.length) throw new HttpError(400, 'The new categories would make the design invalid', { errors });
      plan = first.replan(design);
    }
    const result = db.transaction(() => {
      if (design !== catalog.design) saveDesign(catalog, design);
      const done = { created: 0, updated: 0, same: 0, skipped: 0, choicesAdded: first.plan.newChoices.length, publishedUpdated: [] };
      for (const r of plan.rows) {
        if (r.action === 'create') { createItem(db, catalog.id, r.values); done.created++; }
        else if (r.action === 'update') {
          updateItem(db, r.id, r.values);
          done.updated++;
          if (r.published) done.publishedUpdated.push(r.id); // the site shows it once published again
        }
        else if (r.action === 'same') done.same++;
        else done.skipped++;
      }
      return done;
    })();
    sendJson(res, 200, result);
  }));

  // --- Look up a book or game (by typing or a barcode photo); nothing is written ---

  const NO_LOOKUP = 'This collection has no lookup. Choose Books or Games in its design.';
  const LOOKUP_UNAVAILABLE = 'Lookups are not available.';
  const MAX_QUERY = 200;

  /** A LookupError as a response: the owner's input is a 400, an outside source failing a 502. */
  const lookupFailure = (err) => {
    if (!(err instanceof LookupError)) {
      // Name and message only: no stack, and nothing else that might carry a key.
      console.error(`Lookup error: ${err?.name}: ${err?.message}`);
      throw new HttpError(502, 'That lookup failed. Try again.');
    }
    throw new HttpError(err.kind === 'input' ? 400 : 502, err.message);
  };

  router.add('POST', `${prefix}/catalogs/:id/lookup`, handle(async (req, res) => {
    if (!lookup) throw new HttpError(503, LOOKUP_UNAVAILABLE);
    const catalog = need(req.params.id);
    const kind = lookupKind(catalog);
    if (!kind) throw new HttpError(409, NO_LOOKUP);
    const contentType = String(req.headers['content-type'] || '');
    let input;
    if (contentType.toLowerCase().startsWith('multipart/form-data')) {
      let parsed;
      try {
        parsed = await parseMultipart(req, contentType, { limit: MAX_BYTES + 1_048_576 });
      } catch (err) {
        if (err.status === 413) throw new HttpError(413, 'That photo is too big (25 MB at most).');
        throw new HttpError(400, 'That photo could not be read.');
      }
      if (!parsed.file || parsed.file.data.length === 0) throw new HttpError(400, 'Choose a photo of a barcode.');
      if (parsed.file.data.length > MAX_BYTES) throw new HttpError(413, 'That photo is too big (25 MB at most).');
      input = { image: new Uint8Array(parsed.file.data) };
    } else {
      const { query } = body(req);
      if (typeof query !== 'string') throw new HttpError(400, 'Type an ISBN, barcode or title.');
      if (query.length > MAX_QUERY) throw new HttpError(400, `Search for something shorter (${MAX_QUERY} characters at most)`);
      input = { query };
    }
    try {
      const found = await lookup.find(kind, input);
      sendJson(res, 200, { kind, ...found });
    } catch (err) { lookupFailure(err); }
  }));

  router.add('GET', `${prefix}/catalogs/:id/lookup/cover/:source/:matchId`, handle(async (req, res) => {
    if (!lookup) throw new HttpError(503, LOOKUP_UNAVAILABLE);
    const catalog = need(req.params.id);
    if (!lookupKind(catalog)) throw new HttpError(409, NO_LOOKUP);
    let cover;
    try {
      cover = await lookup.cover(req.params.source, req.params.matchId);
    } catch (err) { lookupFailure(err); }
    if (cover?.expired) throw new HttpError(410, 'Look it up again; that result has expired.');
    if (!cover) throw new HttpError(502, "That cover couldn't be fetched.");
    const bytes = Buffer.from(cover.bytes);
    res.writeHead(200, {
      'Content-Type': cover.type,
      'Content-Length': bytes.length,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
      'Cache-Control': 'private, max-age=1800',
      'X-Cover-Credit': encodeURIComponent(JSON.stringify(cover.credit ?? null)),
    });
    res.end(bytes);
  }));

  if (!ws || !publishing) return;

  // Publish, Unpublish and the collection's own publish (design or level). Not queued by
  // the server (CATALOG_ACTION_PATH): each takes the write lock here, as a post's publish does.
  const publishRoute = (changeOf) => async (req, res) => {
    try {
      const result = await publishing.run(() => publishCatalog({
        ws, db, catalogId: req.params.id, change: changeOf(req),
        confirmRaisePhotoAccess: body(req).confirmRaisePhotoAccess === true,
        deps: publishing.deps(),
      }));
      publishing.onBuilt?.();
      sendJson(res, 200, { status: result.status, url: result.url, sha: result.sha });
    } catch (err) {
      const known = publishErrorResponse(err);
      if (known) return sendJson(res, known.status, known.body);
      console.error('Collection publish error:', err);
      sendJson(res, 500, { error: err.message });
    }
  };
  router.add('POST', `${prefix}/catalogs/:id/publish`, publishRoute(() => null));
  // Publish many drafts (default: every draft of the collection) in one commit, build check and push.
  router.add('POST', `${prefix}/catalogs/:id/publish-drafts`, publishRoute((req) => {
    const catalog = getCatalog(db, req.params.id);
    if (!catalog) throw new PublishRejectedError(404, { error: 'Collection not found' });
    const given = body(req).itemIds;
    if (given !== undefined && (!Array.isArray(given) || given.some((x) => typeof x !== 'string'))) throw new PublishRejectedError(400, { error: 'itemIds must be a list of item ids' });
    const itemIds = given ?? listItems(db, catalog.id).filter((i) => i.status !== 'published').map((i) => i.id);
    if (!itemIds.length) throw new PublishRejectedError(409, { error: 'No drafts to publish.' });
    return { itemIds, publish: true };
  }));
  router.add('POST', `${prefix}/catalogs/:id/items/:itemId/publish`, publishRoute((req) => ({ itemId: req.params.itemId, publish: true })));
  router.add('POST', `${prefix}/catalogs/:id/items/:itemId/unpublish`, publishRoute((req) => ({ itemId: req.params.itemId, publish: false })));
}
