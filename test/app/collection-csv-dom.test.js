import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

// The CSV screens in a real DOM (linkedom), with fetch stubbed.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['window', 'document', 'HTMLElement', 'Event'];
const saved = {};
let createExportView, createImportView, createItemsView, calls, responders, container, confirms;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const $ = (sel) => container.querySelector(sel);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const click = (el) => el.dispatchEvent(new win.Event('click', { bubbles: true }));
const change = (el) => el.dispatchEvent(new win.Event('change', { bubbles: true }));
const pick = (select, value) => { for (const o of select.options) o.toggleAttribute('selected', o.value === value); change(select); };

const agencies = { pcgs: { label: 'PCGS', scale: ['MS-65'], extras: [{ id: 'cac', label: 'CAC sticker', type: 'bool' }] } };
const catalog = {
  id: 'cat_1', slug: 'coins', title: 'Coins', access: 'public',
  design: {
    fields: [{ id: 'f_paid', label: 'Price paid', type: 'money', level: 'private' }],
    lists: [{ id: 'l_den', label: 'Denomination', choices: [] }],
    grading: { level: 'public', agencies: ['pcgs'] },
  },
};
const base = '/catalogs/cat_1';
const plan = (over = {}) => ({
  problems: [], newChoices: [{ listId: 'l_den', listLabel: 'Denomination', path: ['5¢', 'Buffalo'] }],
  counts: { create: 1, update: 1, same: 2, error: 1 },
  rows: [
    { row: 2, action: 'create', title: 'New', changes: [], errors: [], warnings: [] },
    { row: 3, action: 'update', id: 'item_1', published: true, title: 'Old', changes: ['Title'], errors: [], warnings: [] },
    { row: 4, action: 'error', title: 'Bad', changes: [], errors: ['Price paid: "x" is not a number'], warnings: [] },
  ],
  ...over,
});
const preview = (over = {}) => ({
  headers: ['Title', 'Paid'], mapping: ['title', null], samples: [['New', 'Old'], ['1', '2']],
  columns: [{ key: 'title', header: 'Title', level: 'public' }, { key: 'field:f_paid', header: 'Price paid', level: 'private' }],
  plan: plan(), ...over,
});

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = k === 'window' ? win : win[k] ?? globalThis[k]; }
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const path = String(url).replace(/^\/api\/sites\/s1/, '');
    calls.push({ method, path, body });
    const r = responders[`${method} ${path}`];
    if (r) return r(body);
    if (method === 'GET' && path === `${base}/items`) return Response.json({ items: [], tags: [] });
    return Response.json({});
  };
  ({ createExportView, createImportView } = await import('../../app/assets/js/collection-csv.js'));
  ({ createItemsView } = await import('../../app/assets/js/collection-items.js'));
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});
beforeEach(() => {
  calls = []; responders = {}; confirms = [];
  container = win.document.createElement('div');
  win.document.body.append(container);
});

/** Choose a "file": the view reads file.files[0].text(). */
async function chooseFile(content) {
  const input = $('#import-file');
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: bytes.length, arrayBuffer: async () => bytes.buffer }] });
  change(input);
  await settle();
}

describe('Export', () => {
  it('ticks every column, marks private ones, and the link carries the chosen columns', () => {
    container.append(createExportView({ siteId: 's1', catalog, agencies, onClose() {} }));
    const boxes = [...container.querySelectorAll('.csv-column-list input')];
    assert.ok(boxes.length > 8 && boxes.every((b) => b.checked));
    assert.match(text($('.csv-column-list')), /Price paid \(private\)/);
    assert.match(text($('.csv-column-list')), /Grade: CAC sticker/);
    const link = $('#export-download');
    assert.match(link.getAttribute('href'), /^\/api\/sites\/s1\/catalogs\/cat_1\/export\.csv\?columns=id%2Ctitle%2C/);
    click($('#export-none'));
    assert.equal(link.hasAttribute('aria-disabled'), true);
    assert.match(text($('#export-note')), /at least one/);
    const paid = boxes.find((b) => b.value === 'field:f_paid');
    paid.checked = true;
    change(paid);
    assert.equal(link.getAttribute('href').endsWith('?columns=field%3Af_paid'), true);
    assert.equal(link.hasAttribute('aria-disabled'), false);
  });
});

describe('Import', () => {
  it('previews a file: columns with samples, the summary, new categories, problems', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json(preview());
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('Title,Paid\nNew,1\n');
    assert.equal(calls.at(-1).body.csv, 'Title,Paid\nNew,1\n');
    assert.equal(calls.at(-1).body.mapping, null);
    assert.equal($('#import-map-0').value, 'title');
    assert.equal($('#import-map-1').value, '');
    assert.match(text($('#import-columns')), /New · Old/);
    assert.match(text($('#import-summary')), /1 new item \(as a draft\); 1 item updated, 1 of them published; 2 items unchanged; 1 row with problems, skipped/);
    assert.match(text($('.csv-new-choices')), /Denomination: 5¢ > Buffalo/);
    assert.match(text($('#import-errors')), /Row 4, “Bad”: Price paid/);
    assert.equal($('#import-go').textContent, 'Import 2 items');
    assert.equal($('#import-go').disabled, false);
  });

  it('a changed column choice or the categories box asks again with the new mapping', async () => {
    responders[`POST ${base}/import/preview`] = (b) => Response.json(preview({ mapping: b.mapping ?? ['title', null] }));
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('Title,Paid\n');
    pick($('#import-map-1'), 'field:f_paid');
    await settle();
    assert.deepEqual(calls.at(-1).body.mapping, ['title', 'field:f_paid']);
    const box = $('#import-new-choices');
    box.checked = false;
    change(box);
    await settle();
    assert.equal(calls.at(-1).body.createChoices, false);
  });

  it('mapping problems are shown and Import stays off', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json(preview({ plan: plan({ problems: ['“Title” is chosen twice.'], counts: { create: 0, update: 0, same: 0, error: 0 }, rows: [], newChoices: [] }) }));
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('a,b\n');
    assert.match(text($('#import-problems')), /chosen twice/);
    assert.equal($('#import-go').disabled, true);
  });

  it('a file the server can’t read shows its reason', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json({ error: 'This file can’t be read as CSV: A quote opened on line 2 is never closed.' }, { status: 400 });
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('"');
    assert.match(text($('#import-error')), /line 2/);
    assert.equal($('#import-go').closest('[hidden]') !== null, true);
  });

  it('imports, reports, and offers to publish the published items it changed', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json(preview());
    responders[`POST ${base}/import`] = () => Response.json({ created: 1, updated: 1, same: 2, skipped: 1, choicesAdded: 1, publishedUpdated: ['item_1'] });
    responders[`POST ${base}/publish-drafts`] = () => Response.json({ status: 'pushed', url: null });
    let closed = null;
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose(c) { closed = c; } }));
    await chooseFile('Title\nNew\n');
    click($('#import-go'));
    await settle();
    assert.deepEqual(calls.find((c) => c.path === `${base}/import`).body, { csv: 'Title\nNew\n', mapping: ['title', null], createChoices: true });
    assert.match(text($('#import-result')), /1 new draft, 1 item updated, 1 new category, 1 row skipped/);
    click($('#import-publish'));
    await settle();
    assert.deepEqual(calls.at(-1).body, { itemIds: ['item_1'] });
    assert.match(text($('#import-publish-status')), /Published/);
    click($('#import-back'));
    assert.equal(closed, true);
  });
});

describe('Import safety', () => {
  it('Import stays off while a new preview loads, and sends what the shown preview was built from', async () => {
    let release;
    responders[`POST ${base}/import/preview`] = (b) => (b.mapping
      ? new Promise((resolve) => { release = () => resolve(Response.json(preview({ mapping: b.mapping }))); })
      : Response.json(preview()));
    responders[`POST ${base}/import`] = () => Response.json({ created: 1, updated: 0, same: 0, skipped: 0, choicesAdded: 0, publishedUpdated: [] });
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('Title,Paid\nNew,1\n');
    pick($('#import-map-1'), 'field:f_paid');
    await settle();
    assert.equal($('#import-go').disabled, true, 'a preview is on its way');
    click($('#import-go'));
    await settle();
    assert.equal(calls.some((c) => c.path === `${base}/import`), false);
    release();
    await settle();
    assert.equal($('#import-go').disabled, false);
    click($('#import-go'));
    await settle();
    assert.deepEqual(calls.find((c) => c.path === `${base}/import`).body.mapping, ['title', 'field:f_paid']);
  });

  it('a file that is not UTF-8 is read as Windows Latin-1, with a note', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json(preview());
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile(Uint8Array.from([0x54, 0x0a, 0x35, 0xa2, 0x0a])); // "T\n5¢\n" in Windows Latin-1
    assert.equal(calls.at(-1).body.csv, 'T\n5¢\n');
    assert.match(text($('#import-encoding')), /Windows Latin-1/);
  });

  it('date notes from the plan are shown', async () => {
    responders[`POST ${base}/import/preview`] = () => Response.json(preview({ plan: plan({ notes: ['Dates in “Acquired” are read as day/month.'] }) }));
    container.append(createImportView({ siteId: 's1', catalog, confirm: async () => true, onClose() {} }));
    await chooseFile('Title\nA\n');
    assert.match(text($('#import-notes')), /day\/month/);
  });
});

describe('Items list', () => {
  it('Export CSV and Import CSV open their screens, and Back returns to the list', async () => {
    const view = createItemsView({ siteId: 's1', container, catalog, agencies, confirm: async () => true });
    await view.show();
    click($('#items-export'));
    assert.ok($('#collection-export'));
    click($('[data-role="back"]'));
    await settle();
    assert.ok($('#items-new'));
    click($('#items-import'));
    assert.ok($('#collection-import'));
    click($('#import-cancel'));
    await settle();
    assert.ok($('#items-import'));
  });
});
