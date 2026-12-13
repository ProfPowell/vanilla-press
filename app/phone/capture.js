/**
 * Phone capture page: pair, pick a collection, take photos, fill in what you
 * like, save as a draft. Talks only to the phone server's `/phone/api/`.
 * @module phone/capture
 */
import { downscaleImage } from '/phone/downscale.js';
import { fillFromMatch, lookupKind } from '/phone/lookup-fill.js';
import { createLookupRow } from './lookup-row.js';
import {
  effectiveAccess, flattenChoices, parseRoute, routeHash, itemBody, fieldValue, fieldText,
  findItems, guessPhoneName,
} from './capture-model.js';

const app = document.getElementById('app');
const where = document.getElementById('phone-where');

/** Thrown when the phone is not (or no longer) paired. */
class Unpaired extends Error {}

/** Data this page has loaded: per site, its collections; per collection, items and tags. */
const cache = { sites: null, catalogs: new Map(), agencies: new Map() };
let flash = '';
let leaving = null; // () => boolean: whether the open form may be left without asking
let formDirty = () => false; // whether the open form has unsaved changes or uploads running

/** A form's unsaved draft in sessionStorage; `base` ties it to the item version it started from. */
function draftStore(hash, base) {
  const key = `vp-phone-draft:${hash}`;
  return {
    read() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
        return saved && saved.base === base ? saved.draft : null;
      } catch { return null; }
    },
    write(draft) {
      try { sessionStorage.setItem(key, JSON.stringify({ base, draft })); } catch { /* private mode or full: in memory only */ }
    },
    clear() {
      try { sessionStorage.removeItem(key); } catch { /* nothing kept */ }
    },
  };
}

// --- DOM helper -------------------------------------------------------------------------

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function show(title, ...kids) {
  app.replaceChildren(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  document.title = `${title} - Capture`;
  app.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// --- API ----------------------------------------------------------------------------------

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/phone/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (res.status === 401) throw new Unpaired(data?.error || 'This phone isn’t paired.');
  if (!res.ok) {
    const err = new Error([data?.error, ...(data?.errors || [])].filter(Boolean).join(' ') || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const siteApi = (siteId) => `/sites/${encodeURIComponent(siteId)}`;
const mediaUrl = (siteId, file) => `/phone/media/${encodeURIComponent(siteId)}/${encodeURIComponent(file)}`;

async function uploadPhoto(siteId, file, access, credit) {
  const form = new FormData();
  form.append('file', file, file.name || 'photo.jpg');
  form.append('access', access);
  if (credit) form.append('credit', JSON.stringify(credit));
  const res = await fetch(`/phone/api${siteApi(siteId)}/media`, { method: 'POST', body: form, credentials: 'same-origin' });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  if (res.status === 401) throw new Unpaired('This phone isn’t paired.');
  if (!res.ok || !data?.filename) throw new Error(data?.error || `Upload failed (${res.status})`);
  return data.filename;
}

async function sites() {
  cache.sites ??= await api('/sites');
  return cache.sites;
}
async function catalogs(siteId, { fresh = false } = {}) {
  if (fresh || !cache.catalogs.has(siteId)) cache.catalogs.set(siteId, (await api(`${siteApi(siteId)}/catalogs`)).catalogs);
  return cache.catalogs.get(siteId);
}
async function catalog(siteId, catalogId) {
  const found = (await catalogs(siteId)).find((c) => c.id === catalogId);
  if (!found) throw new Error('That collection is gone. Go back and pick another.');
  return found;
}
async function agencies(siteId) {
  if (!cache.agencies.has(siteId)) cache.agencies.set(siteId, (await api(`${siteApi(siteId)}/catalogs/templates`)).agencies || {});
  return cache.agencies.get(siteId);
}

// --- Views ----------------------------------------------------------------------------

function errorView(err) {
  show('Problem',
    h('h1', {}, 'Something went wrong'),
    h('p', { class: 'phone-error', role: 'alert' }, err.message || String(err)),
    h('p', {}, 'Is Vanilla Press still running on the Mac, with phone capture on?'),
    h('button', { type: 'button', onclick: () => route() }, 'Try again'));
}

function pairView(message) {
  where.textContent = '';
  const code = new URLSearchParams(location.search).get('code') || '';
  const name = h('input', { id: 'pair-name', type: 'text', autocomplete: 'off', maxlength: '60', value: guessPhoneName(navigator.userAgent) });
  const codeInput = h('input', { id: 'pair-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]*', maxlength: '6', value: code });
  const status = h('p', { class: 'phone-status', role: 'status' });
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      status.textContent = 'Pairing…';
      try {
        await api('/pair', { method: 'POST', body: { code: codeInput.value, name: name.value } });
        history.replaceState(null, '', '/phone/');
        flash = 'This phone is paired. To get back here quickly, use Share → Add to Home Screen. If the Home Screen copy asks to pair, make a new code on the Mac and type it in there.';
        route();
      } catch (err) {
        status.textContent = '';
        status.className = 'phone-error';
        status.textContent = err.message;
      }
    },
  },
  h('label', { for: 'pair-code' }, 'Pairing code'),
  codeInput,
  h('p', { class: 'phone-hint' }, 'On the Mac: Vanilla Press → Phone → Make a pairing code. Scan the QR code with the camera, or type the six digits.'),
  h('label', { for: 'pair-name' }, 'Name this phone'),
  name,
  h('p', { class: 'phone-hint' }, 'The Mac lists paired phones by this name, so you can remove one later.'),
  h('button', { type: 'submit', class: 'phone-primary phone-wide' }, 'Pair this phone'),
  status);
  show('Pair', h('h1', {}, 'Pair this phone'), message ? h('p', {}, message) : null, form);
}

async function sitesView() {
  const list = await sites();
  if (list.length === 1) { location.replace(routeHash({ siteId: list[0].id })); return; }
  where.textContent = '';
  show('Sites',
    h('h1', {}, 'Sites'),
    list.length
      ? h('ul', { class: 'phone-list' }, ...list.map((s) => h('li', {}, h('a', { href: routeHash({ siteId: s.id }) }, s.name))))
      : h('p', {}, 'No sites yet. Add one in Vanilla Press on the Mac.'));
}

async function catalogsView({ siteId }) {
  const list = await catalogs(siteId, { fresh: true });
  const site = (await sites()).find((s) => s.id === siteId);
  where.textContent = site?.name || '';
  const many = (await sites()).length > 1;
  show('Collections',
    takeFlash(),
    h('h1', {}, 'Collections'),
    list.length
      ? h('ul', { class: 'phone-list' }, ...list.map((c) => h('li', {}, h('a', { href: routeHash({ siteId, catalogId: c.id }) },
        h('span', {}, c.title, h('span', { class: 'phone-meta' }, `${c.itemCount} item${c.itemCount === 1 ? '' : 's'}`))))))
      : h('p', {}, 'No collections yet. Make one in Vanilla Press on the Mac first.'),
    many ? h('p', {}, h('a', { href: '#/s' }, 'Other sites')) : null);
}

function takeFlash() {
  if (!flash) return null;
  const el = h('p', { class: 'phone-flash', role: 'status' }, flash);
  flash = '';
  return el;
}

async function itemsView({ siteId, catalogId }) {
  const c = await catalog(siteId, catalogId);
  const { items } = await api(`${siteApi(siteId)}/catalogs/${encodeURIComponent(catalogId)}/items`);
  where.textContent = c.title;
  const list = h('ul', { class: 'phone-list', id: 'items' });
  const draw = (q) => {
    const found = findItems(items, q);
    list.replaceChildren(...found.map((item) => {
      const main = (item.photos || []).find((p) => p.main) || item.photos?.[0];
      return h('li', {}, h('a', { href: routeHash({ siteId, catalogId, itemId: item.id }) },
        main ? h('img', { src: mediaUrl(siteId, main.file), alt: '', loading: 'lazy' }) : h('span', { class: 'phone-thumb-empty' }),
        h('span', {}, item.title, item.tags?.length ? h('span', { class: 'phone-meta' }, item.tags.join(', ')) : null),
        h('span', { class: 'phone-badge' }, item.status === 'published' ? 'Published' : 'Draft')));
    }));
    if (!found.length) list.replaceChildren(h('li', { class: 'phone-hint' }, items.length ? 'Nothing matches.' : 'No items yet.'));
  };
  const search = h('input', { type: 'search', id: 'item-search', placeholder: 'Search titles and tags', 'aria-label': 'Search items', class: 'phone-search', oninput: (e) => draw(e.target.value) });
  draw('');
  show(c.title,
    takeFlash(),
    h('h1', {}, c.title),
    h('p', {}, h('a', { href: routeHash({ siteId, catalogId, view: 'new' }), class: 'phone-button phone-primary phone-wide', role: 'button', style: 'display:block;text-align:center;text-decoration:none;line-height:2.75rem' }, 'New item')),
    items.length > 5 ? search : null,
    list,
    h('p', {}, h('a', { href: routeHash({ siteId }) }, 'All collections')));
}

async function itemView({ siteId, catalogId, itemId }) {
  const c = await catalog(siteId, catalogId);
  const { tags } = await api(`${siteApi(siteId)}/catalogs/${encodeURIComponent(catalogId)}/items`);
  const item = itemId ? await api(`${siteApi(siteId)}/catalogs/${encodeURIComponent(catalogId)}/items/${encodeURIComponent(itemId)}`) : null;
  const grading = c.design?.grading ? await agencies(siteId) : {};
  where.textContent = c.title;
  itemForm({ siteId, catalog: c, item, usedTags: tags || [], grading });
}

// --- The item form ----------------------------------------------------------------------

function itemForm({ siteId, catalog: c, item, usedTags, grading }) {
  let design = c.design || { fields: [], lists: [] };
  // iOS may reload the page while the camera is open: the draft is kept in sessionStorage
  // (for this form, and this version of the item) until it is saved or abandoned.
  const keep = draftStore(location.hash, item?.updated || 'new');
  const restored = keep.read();
  const draft = restored || structuredClone(item || {});
  draft.photos ||= []; draft.categories ||= {}; draft.fields ||= {}; draft.tags ||= [];
  let dirty = Boolean(restored);
  let uploading = 0; // photo uploads in flight
  let saving = false;
  const touch = () => { dirty = true; keep.write(draft); };
  formDirty = () => dirty || uploading > 0;
  leaving = () => {
    if (!formDirty()) return true;
    if (!confirm('Leave without saving? Photos you added stay in the media library.')) return false;
    keep.clear();
    return true;
  };

  const status = h('p', { class: 'phone-status', role: 'status', id: 'item-status' });
  const error = h('p', { class: 'phone-error', role: 'alert', id: 'item-error', hidden: true });
  const setError = (msg) => { error.textContent = msg || ''; error.hidden = !msg; };

  // Photos
  const photos = h('ul', { class: 'phone-photos', id: 'photos' });
  const drawPhotos = () => {
    if (draft.photos.length && !draft.photos.some((p) => p.main)) draft.photos[0].main = true;
    photos.replaceChildren(...draft.photos.map((p, i) => h('li', { 'data-main': p.main || null },
      h('img', { src: mediaUrl(siteId, p.file), alt: p.main ? 'Main photo' : `Photo ${i + 1}` }),
      p.main
        ? h('span', { class: 'phone-hint' }, 'Main photo')
        : h('button', { type: 'button', onclick: () => { draft.photos.forEach((q) => { q.main = q === p; }); touch(); drawPhotos(); } }, 'Make main'),
      h('button', { type: 'button', 'aria-label': `Remove photo ${i + 1}`, onclick: () => { draft.photos.splice(i, 1); touch(); drawPhotos(); } }, 'Remove'))));
  };
  const onFiles = async (input) => {
    const files = [...(input.files || [])];
    input.value = '';
    if (!files.length) return;
    uploading++; setError('');
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      status.textContent = files.length > 1 ? `Uploading photo ${i + 1} of ${files.length}…` : 'Uploading photo…';
      try {
        const small = await downscaleImage(files[i]);
        const file = await uploadPhoto(siteId, small, effectiveAccess(draft.access, c.access));
        draft.photos.push({ file, main: false });
        touch(); drawPhotos();
      } catch (err) {
        if (err instanceof Unpaired) { uploading--; throw err; }
        failed.push(err.message);
      }
    }
    uploading--;
    if (!uploading) status.textContent = '';
    if (failed.length) setError(`Not uploaded: ${failed.join(' ')}`);
  };
  const pick = (label, attrs) => h('label', { class: 'phone-button phone-pick' }, label,
    h('input', { type: 'file', accept: 'image/*', ...attrs, onchange: (e) => onFiles(e.target).catch(fail) }));
  drawPhotos();

  // Title
  const title = h('input', { id: 'item-title', type: 'text', maxlength: '160', value: draft.title || '', placeholder: 'You can fill this in later', oninput: (e) => { draft.title = e.target.value; touch(); } });

  // Categories
  const lists = h('div', { id: 'lists' });
  const drawLists = () => {
    lists.replaceChildren(...(design.lists || []).map((list) => {
      const chosen = draft.categories[list.id] || [];
      const names = new Map(flattenChoices(list.choices));
      const id = `list-${list.id}`;
      const add = h('div', { class: 'phone-row', hidden: true },
        h('input', { type: 'text', 'aria-label': `New ${list.label}`, placeholder: `New ${list.label}`, maxlength: '50' }), // the server's MAX_CHOICE_LABEL
        h('button', {
          type: 'button',
          onclick: async (e) => {
            const input = e.target.previousElementSibling;
            const label = input.value.trim();
            if (!label) return;
            try {
              const out = await api(`${siteApi(siteId)}/catalogs/${encodeURIComponent(c.id)}/choices`, { method: 'POST', body: { listId: list.id, label } });
              design = out.design;
              c.design = out.design;
              draft.categories[list.id] = [...chosen, out.id];
              touch(); drawLists();
            } catch (err) { fail(err); }
          },
        }, 'Add'));
      const select = h('select', {
        id,
        onchange: (e) => {
          const v = e.target.value;
          if (v === '__new') { add.hidden = false; add.querySelector('input').focus(); e.target.value = ''; return; }
          if (!v) return;
          draft.categories[list.id] = [...chosen, v];
          touch(); drawLists();
        },
      },
      h('option', { value: '' }, chosen.length ? 'Add another…' : 'Choose…'),
      ...flattenChoices(list.choices).filter(([cid]) => !chosen.includes(cid)).map(([cid, name]) => h('option', { value: cid }, name)),
      h('option', { value: '__new' }, `+ New ${list.label.toLowerCase()}…`));
      return h('div', {},
        h('label', { for: id }, list.label),
        chosen.length ? h('ul', { class: 'phone-chips' }, ...chosen.map((cid) => h('li', {}, names.get(cid) || cid,
          h('button', {
            type: 'button', 'aria-label': `Remove ${names.get(cid) || cid}`,
            onclick: () => {
              const next = chosen.filter((x) => x !== cid);
              if (next.length) draft.categories[list.id] = next; else delete draft.categories[list.id];
              touch(); drawLists();
            },
          }, '×')))) : null,
        select, add);
    }));
  };
  drawLists();

  // Fields (a lookup redraws them)
  const fieldInput = (f) => {
    const id = `field-${f.id}`;
    const value = fieldText(f, draft.fields[f.id]);
    const set = (e) => { draft.fields[f.id] = fieldValue(f, e.target.value); touch(); };
    let control;
    if (f.type === 'choice') {
      control = h('select', { id, onchange: set }, h('option', { value: '' }, '—'), ...(f.options || []).map((o) => h('option', { value: o }, o)));
      control.value = value;
    } else if (f.type === 'bool') {
      control = h('select', { id, onchange: set }, h('option', { value: '' }, '—'), h('option', { value: 'yes' }, 'Yes'), h('option', { value: 'no' }, 'No'));
      control.value = value;
    } else {
      const type = { date: 'date', url: 'url' }[f.type] || 'text';
      const inputmode = { number: 'decimal', money: 'decimal' }[f.type];
      control = h('input', { id, type, inputmode, value, autocomplete: 'off', oninput: set });
    }
    const level = f.level && f.level !== 'public' ? ` (${f.level})` : '';
    return h('div', {}, h('label', { for: id }, f.label, level ? h('span', { class: 'phone-meta', style: 'display:inline;font-weight:normal' }, level) : null), control);
  };

  const fieldsBox = h('div', { id: 'fields' });
  const drawFields = () => fieldsBox.replaceChildren(...(design.fields || []).map(fieldInput));
  drawFields();

  // Look up (books and games): fills what is empty; the owner still presses Save
  const lookup = createLookupRow({
    base: `/phone/api${siteApi(siteId)}/catalogs/${encodeURIComponent(c.id)}/lookup`,
    kind: lookupKind({ ...c, design }),
    getDesign: () => design,
    draft,
    fill: fillFromMatch,
    onFilled: () => { title.value = draft.title || ''; drawLists(); drawFields(); touch(); },
    setError: (msg) => setError(msg),
    upload: (file, credit) => uploadPhoto(siteId, file, effectiveAccess(draft.access, c.access), credit),
    onUnpaired: (msg) => pairView(msg),
  });

  // Grade
  const gradeBox = h('div', { id: 'grade' });
  const drawGrade = () => {
    const g = design.grading;
    if (!g) { gradeBox.replaceChildren(); return; }
    const ids = (g.agencies || []).filter((a) => grading[a]);
    const agency = h('select', {
      id: 'grade-agency',
      onchange: (e) => { draft.grade = e.target.value ? { agency: e.target.value, value: '', extras: {}, other: '' } : null; touch(); drawGrade(); },
    }, h('option', { value: '' }, 'No grade'), ...ids.map((a) => h('option', { value: a }, grading[a].label || a)));
    agency.value = draft.grade?.agency || '';
    const kids = [h('label', { for: 'grade-agency' }, 'Grading company'), agency];
    if (draft.grade?.agency) {
      const scale = grading[draft.grade.agency]?.scale || [];
      const value = h('select', { id: 'grade-value', onchange: (e) => { draft.grade.value = e.target.value; touch(); } },
        h('option', { value: '' }, 'Choose a grade'), ...scale.map((v) => h('option', { value: v }, v)));
      value.value = draft.grade.value || '';
      kids.push(h('label', { for: 'grade-value' }, 'Grade'), value);
    }
    gradeBox.replaceChildren(...kids);
  };
  drawGrade();

  // Tags
  const tagChips = h('ul', { class: 'phone-chips', id: 'tags' });
  const drawTags = () => tagChips.replaceChildren(...draft.tags.map((t) => h('li', {}, t,
    h('button', { type: 'button', 'aria-label': `Remove tag ${t}`, onclick: () => { draft.tags = draft.tags.filter((x) => x !== t); touch(); drawTags(); } }, '×'))));
  const tagInput = h('input', { id: 'tag-input', type: 'text', list: 'used-tags', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'Add a tag' });
  const addTag = () => {
    const t = tagInput.value.trim();
    if (t && !draft.tags.includes(t)) { draft.tags.push(t); touch(); drawTags(); }
    tagInput.value = '';
  };
  tagInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } });
  tagInput.addEventListener('change', addTag); // picking from the suggestions
  drawTags();

  // Rating and notes
  const rating = h('select', { id: 'item-rating', onchange: (e) => { draft.rating = e.target.value ? Number(e.target.value) : null; touch(); } },
    h('option', { value: '' }, 'No rating'), ...[1, 2, 3, 4, 5].map((n) => h('option', { value: String(n) }, `${'★'.repeat(n)} (${n} of 5)`)));
  rating.value = draft.rating ? String(draft.rating) : '';
  const description = h('textarea', { id: 'item-description', oninput: (e) => { draft.description = e.target.value; touch(); } });
  description.value = draft.description || '';

  // Save
  const save = async (again) => {
    if (uploading) { setError('Wait for the photos to finish uploading, then save.'); return; }
    if (saving) return;
    saving = true; setError(''); status.textContent = 'Saving…';
    const pickers = [...app.querySelectorAll('input[type=file]')];
    pickers.forEach((i) => { i.disabled = true; }); // no upload may start that this save would miss
    let coverWarning = '';
    try {
      if (lookup) { coverWarning = (await lookup.beforeSave()).warning || ''; drawPhotos(); }
    } catch (err) { coverWarning = `Saved without the cover: ${err.message}`; }
    const body = itemBody(draft);
    const base = `${siteApi(siteId)}/catalogs/${encodeURIComponent(c.id)}/items`;
    try {
      const saved = item
        ? await api(`${base}/${encodeURIComponent(item.id)}`, { method: 'PUT', body })
        : await api(base, { method: 'POST', body });
      dirty = false;
      keep.clear();
      flash = item ? `Saved “${saved.title}”.` : `Saved “${saved.title}” as a draft. Finish and publish it on the Mac.`;
      if (coverWarning) flash += ` ${coverWarning}`;
      location.hash = again ? routeHash({ siteId, catalogId: c.id, view: 'new' }) : routeHash({ siteId, catalogId: c.id });
      if (again) route(); // same hash when adding another from a new item
    } catch (err) {
      if (err instanceof Unpaired) throw err;
      setError(err.message);
      status.textContent = '';
    } finally {
      saving = false;
      pickers.forEach((i) => { i.disabled = false; });
    }
  };
  const fail = (err) => { if (err instanceof Unpaired) pairView(err.message); else setError(err.message); };

  const published = item?.status === 'published';
  show(item ? (item.title || 'Item') : 'New item',
    takeFlash(),
    h('h1', {}, item ? 'Edit item' : `New ${c.title} item`),
    restored ? h('p', { class: 'phone-flash', role: 'status' }, 'Restored what you entered before the page reloaded. Save to keep it.') : null,
    published ? h('p', { class: 'phone-hint' }, 'This item is published. Your changes are saved here; publish them from the Mac to update the site.') : null,
    lookup?.el,
    h('form', { onsubmit: (e) => { e.preventDefault(); save(false).catch(fail); }, id: 'item-form' },
      h('h2', {}, 'Photos'),
      photos,
      h('div', { class: 'phone-row' },
        pick('Take photo', { capture: 'environment' }),
        pick('Choose photos', { multiple: true })),
      h('label', { for: 'item-title' }, 'Title'),
      title,
      lists,
      fieldsBox,
      gradeBox,
      h('label', { for: 'tag-input' }, 'Tags'),
      tagChips,
      h('div', { class: 'phone-row' }, tagInput, h('button', { type: 'button', onclick: addTag }, 'Add')),
      h('datalist', { id: 'used-tags' }, ...usedTags.map((t) => h('option', { value: t }))),
      h('label', { for: 'item-rating' }, 'Rating'),
      rating,
      h('label', { for: 'item-description' }, 'Description'),
      description,
      h('p', { class: 'phone-hint' }, 'Grading details, links, video, who can see it and publishing are on the Mac.'),
      error,
      h('div', { class: 'phone-save' }, status, h('div', { class: 'phone-row' },
        h('button', { type: 'submit', class: 'phone-primary' }, 'Save'),
        item ? null : h('button', { type: 'button', onclick: () => save(true).catch(fail) }, 'Save and add another')))));
}

// --- Routing ------------------------------------------------------------------------------

let current = location.hash;
async function route() {
  const r = parseRoute(location.hash);
  current = location.hash;
  leaving = null;
  formDirty = () => false;
  try {
    if (r.view === 'sites') await sitesView();
    else if (r.view === 'catalogs') await catalogsView(r);
    else if (r.view === 'items') await itemsView(r);
    else await itemView(r);
  } catch (err) {
    if (err instanceof Unpaired) pairView(new URLSearchParams(location.search).get('code') ? '' : err.message);
    else errorView(err);
  }
}

window.addEventListener('beforeunload', (e) => { if (formDirty()) e.preventDefault(); });
window.addEventListener('hashchange', () => {
  if (location.hash === current) return;
  if (leaving && !leaving()) { history.replaceState(null, '', current); return; }
  route();
});

// A pairing link: an already paired phone just carries on; any other gets the pairing form.
if (new URLSearchParams(location.search).get('code')) {
  api('/me').then(() => { history.replaceState(null, '', '/phone/'); route(); }, () => pairView(''));
} else {
  route();
}
