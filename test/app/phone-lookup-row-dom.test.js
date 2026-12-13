import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { fillFromMatch } from '../../src/catalogs/lookup-fill.js';

// The phone's Look up row in a real DOM (linkedom), with fetch stubbed.
// capture.js runs on import (it needs the whole page), so the row lives in its own module.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['window', 'document', 'HTMLElement', 'Event'];
const saved = {};
let createLookupRow, calls, responders, row, draft, errors, uploads, design;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
const $ = (sel) => win.document.querySelector(sel);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const click = (el) => el.dispatchEvent(new win.Event('click', { bubbles: true }));

const BASE = '/phone/api/sites/s1/catalogs/c1/lookup';
const hobbit = {
  source: 'openlibrary', id: 'OL1M', title: 'The Hobbit', line: 'J.R.R. Tolkien · 1966', hasCover: true,
  fields: { Author: 'J.R.R. Tolkien', Year: '1966', Publisher: 'Ballantine' }, lists: { Genre: ['Fantasy', 'Zzz'] },
  credit: { name: 'Cover from Open Library', site: 'Open Library', url: 'https://openlibrary.org', extra: 'drop me' },
};
const books = () => ({
  fields: [{ id: 'f_a', label: 'Author', type: 'text' }, { id: 'f_y', label: 'Year', type: 'number' }, { id: 'f_p', label: 'Publisher', type: 'text' }],
  lists: [{ id: 'l_g', label: 'Genre', choices: [{ id: 'c_f', label: 'Fantasy' }] }],
});

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = k === 'window' ? win : win[k] ?? globalThis[k]; }
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const isForm = init.body instanceof FormData;
    calls.push({ method, url: String(url), body: init.body && !isForm ? JSON.parse(init.body) : null, form: isForm ? init.body : null, credentials: init.credentials });
    const r = responders[`${method} ${url}`];
    if (r) return r(init);
    return Response.json({ error: 'unexpected' }, { status: 500 });
  };
  ({ createLookupRow } = await import('../../app/phone/lookup-row.js'));
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});

const cover = () => new Response(new Uint8Array([1, 2, 3]), {
  headers: { 'Content-Type': 'image/jpeg', 'X-Cover-Credit': encodeURIComponent(JSON.stringify(hobbit.credit)) },
});

function mount(over = {}) {
  win.document.body.replaceChildren();
  design = books();
  draft = { title: '', fields: {}, categories: {}, photos: [], tags: [] };
  errors = []; uploads = [];
  row = createLookupRow({
    base: BASE,
    kind: 'books',
    getDesign: () => design,
    draft,
    fill: fillFromMatch,
    onFilled: () => {},
    setError: (m) => errors.push(m),
    upload: async (file, credit, alt) => { uploads.push({ file, credit, alt }); return 'cover-saved.jpg'; },
    ...over,
  });
  win.document.body.append(row.el);
}

describe('phone Look up row', () => {
  beforeEach(() => { calls = []; responders = {}; });

  it('has a scan button, a text box and Search; nothing when the kind is null', () => {
    mount();
    assert.ok($('#lookup'));
    const file = $('#lookup input[type=file]');
    assert.equal(file.getAttribute('accept'), 'image/*');
    assert.equal(file.getAttribute('capture'), 'environment');
    assert.equal($('#lookup-text').getAttribute('placeholder'), 'ISBN, barcode or title…');
    assert.match(text($('#lookup')), /Scan barcode/);
    assert.match(text($('#lookup-search')), /^Search$/);
    assert.equal(createLookupRow({ base: BASE, kind: null }), null);
  });

  it('a typed search posts { query } and lists the matches', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit, { ...hobbit, id: 'OL2M', title: 'Other', hasCover: false }] });
    $('#lookup-text').value = 'the hobbit';
    click($('#lookup-search'));
    await settle();
    assert.deepEqual(calls[0].body, { query: 'the hobbit' });
    assert.equal(calls[0].credentials, 'same-origin');
    const buttons = win.document.querySelectorAll('#lookup-results button');
    assert.equal(buttons.length, 2);
    assert.match(text(buttons[0]), /The Hobbit.*J\.R\.R\. Tolkien · 1966/);
    assert.equal(buttons[0].querySelector('img').getAttribute('src'), `${BASE}/cover/openlibrary/OL1M`);
    assert.equal(buttons[1].querySelector('img'), null);
  });

  it('tapping fills only empty inputs; a typed Author survives; the fill line says what happened', async () => {
    mount();
    draft.fields.f_a = 'Typed Author';
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [{ ...hobbit, source: 'igdb' }], note: 'Showing the first 10.' });
    $('#lookup-text').value = 'hobbit';
    click($('#lookup-search'));
    await settle();
    assert.match(text($('#lookup-note')), /Showing the first 10\./);
    click($('#lookup-results button'));
    await settle();
    assert.equal(draft.fields.f_a, 'Typed Author');
    assert.equal(draft.fields.f_p, 'Ballantine');
    assert.equal(draft.title, 'The Hobbit');
    assert.deepEqual(draft.categories.l_g, ['c_f']);
    const line = text($('#lookup-filled'));
    assert.match(line, /^Filled from Open Library: title, year, publisher, genre\. Check them, then Save\./);
    assert.match(line, /Not in your lists: Zzz/);
    assert.doesNotMatch(line, /Not sure which/);
  });

  it('says so when nothing was filled, and names the game and barcode services in plain words', async () => {
    mount();
    draft.title = 'T'; draft.fields = { f_a: 'a', f_y: 1, f_p: 'p' }; draft.categories = { l_g: ['c_f'] };
    const m = { ...hobbit, credit: { ...hobbit.credit, site: 'IGDB' } };
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [m] });
    $('#lookup-text').value = 'x'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    assert.match(text($('#lookup-filled')), /^Nothing new to fill from the game database\./);
    const m2 = { ...hobbit, credit: { ...hobbit.credit, site: 'UPCitemdb' }, fields: { Author: 'x' } };
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'code', matches: [m2] });
    click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    assert.match(text($('#lookup-filled')), /from the barcode lookup/);
  });

  it('#use-cover is checked with no photos and unchecked with one', async () => {
    for (const [photos, want] of [[[], true], [[{ file: 'a.jpg', main: true }], false]]) {
      mount();
      draft.photos.push(...photos);
      responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
      $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
      click($('#lookup-results button')); await settle();
      assert.equal($('#use-cover').hasAttribute('checked') || $('#use-cover').checked === true, want);
      assert.match(text($('#lookup-cover')), /Use this cover/);
    }
  });

  it('a match with no cover shows no cover box and saves nothing', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [{ ...hobbit, hasCover: false }] });
    $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    assert.equal($('#use-cover'), null);
    assert.deepEqual(await row.beforeSave(), {});
    assert.equal(uploads.length, 0);
  });

  it('on Save the cover is uploaded first, with its credit, and leads the photos', async () => {
    mount();
    draft.photos.push({ file: 'mine.jpg', main: true });
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
    responders[`GET ${BASE}/cover/openlibrary/OL1M`] = cover;
    $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    $('#use-cover').checked = true;
    const out = await row.beforeSave();
    assert.deepEqual(out, {});
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].file.name, 'cover-openlibrary-OL1M.jpg');
    assert.equal(uploads[0].file.size, 3);
    assert.deepEqual(uploads[0].credit, { name: 'Cover from Open Library', site: 'Open Library', url: 'https://openlibrary.org' });
    assert.equal(draft.photos[0].file, 'cover-saved.jpg');
    assert.equal(draft.photos[0].main, true);
    assert.equal(draft.photos[1].file, 'mine.jpg');
    assert.equal(draft.photos[1].main, false);
    await row.beforeSave(); // a second save does not upload it again
    assert.equal(uploads.length, 1);
  });

  it('an unticked box uploads nothing', async () => {
    mount();
    draft.photos.push({ file: 'mine.jpg', main: true });
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
    $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    await row.beforeSave();
    assert.equal(uploads.length, 0);
    assert.equal(draft.photos.length, 1);
  });

  it('a cover that cannot be fetched lets the item save without it, with a reason', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
    responders[`GET ${BASE}/cover/openlibrary/OL1M`] = () => Response.json({ error: 'Look it up again; that result has expired.' }, { status: 410 });
    $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    $('#use-cover').checked = true; // linkedom keeps the attribute only; a browser sets both
    const out = await row.beforeSave();
    assert.equal(out.warning, 'Saved without the cover: Look it up again; that result has expired.');
    assert.equal(draft.photos.length, 0);
  });

  it('a scan sends multipart with the chosen file', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'code', matches: [hobbit] });
    const input = $('#lookup input[type=file]');
    const file = new File([new Uint8Array([9, 9])], 'shot.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new win.Event('change', { bubbles: true }));
    await settle();
    assert.equal(calls[0].body, null);
    assert.equal(calls[0].form.get('file').name, 'shot.jpg');
    assert.equal(win.document.querySelectorAll('#lookup-results button').length, 1);
  });

  it('a dropped image file posts as multipart; other drops are ignored', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'code', matches: [hobbit] });
    const drop = (files) => {
      const e = new win.Event('drop', { bubbles: true, cancelable: true });
      e.dataTransfer = { files };
      $('#lookup').dispatchEvent(e);
      return e;
    };
    const e1 = drop([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    await settle();
    assert.equal(calls.length, 0);
    assert.equal(e1.defaultPrevented, true);
    drop([new File([new Uint8Array([9])], 'shot.jpg', { type: 'image/jpeg' })]);
    await settle();
    assert.equal(calls[0].form.get('file').name, 'shot.jpg');
    assert.equal(win.document.querySelectorAll('#lookup-results button').length, 1);
  });

  it('scanLabel renames the photo button', () => {
    mount({ scanLabel: 'Choose a photo of a barcode' });
    assert.match(text($('#lookup')), /Choose a photo of a barcode/);
  });

  it('an error response shows in the row itself, as an alert, and is cleared by the next lookup', async () => {
    mount();
    const err = $('#lookup-error');
    assert.equal(err.getAttribute('role'), 'alert');
    assert.equal(err.hasAttribute('hidden'), true);
    assert.equal($('#lookup-status').compareDocumentPosition(err) & 4, 4, 'next to the status, inside the row');
    assert.ok($('#lookup').contains(err));
    responders[`POST ${BASE}`] = () => Response.json({ error: 'Couldn’t read a barcode in that photo. Try again.' }, { status: 400 });
    $('#lookup-text').value = 'x'; click($('#lookup-search')); await settle();
    assert.equal(text(err), 'Couldn’t read a barcode in that photo. Try again.');
    assert.equal(err.hasAttribute('hidden'), false);
    assert.deepEqual(errors.filter(Boolean), [], 'not reported through the form error line');
    assert.equal(win.document.querySelectorAll('#lookup-results button').length, 0);
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
    click($('#lookup-search')); await settle();
    assert.equal(text(err), '');
    assert.equal(err.hasAttribute('hidden'), true);
  });

  it('a failed request, a failed scan and a failed drop all show in the row', async () => {
    mount();
    responders[`POST ${BASE}`] = () => { throw new Error('Network down'); };
    $('#lookup-text').value = 'x'; click($('#lookup-search')); await settle();
    assert.equal(text($('#lookup-error')), 'Network down');
    const dropped = new win.Event('drop', { bubbles: true, cancelable: true });
    dropped.dataTransfer = { files: [new File([new Uint8Array([9])], 'shot.jpg', { type: 'image/jpeg' })] };
    $('#lookup-error').textContent = '';
    $('#lookup').dispatchEvent(dropped); await settle();
    assert.equal(text($('#lookup-error')), 'Network down');
    assert.deepEqual(errors.filter(Boolean), []);
  });

  it('zero matches with a note shows only the note; without one, the nothing-found line', async () => {
    mount();
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'code', matches: [], note: 'No book has that barcode; try the ISBN (it starts 978 or 979).' });
    $('#lookup-text').value = '045496830434'; click($('#lookup-search')); await settle();
    assert.equal(text($('#lookup-note')), 'No book has that barcode; try the ISBN (it starts 978 or 979).');
    assert.doesNotMatch(text($('#lookup-results')), /Nothing found/);
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [] });
    click($('#lookup-search')); await settle();
    assert.match(text($('#lookup-results')), /Nothing found\. Try the title/);
    assert.equal(text($('#lookup-note')), '');
  });

  it('a stored cover gets the alt text "Cover of <title>" and the form is told', async () => {
    let added = 0;
    mount({ onCoverAdded: () => { added++; } });
    responders[`POST ${BASE}`] = () => Response.json({ kind: 'search', matches: [hobbit] });
    responders[`GET ${BASE}/cover/openlibrary/OL1M`] = cover;
    $('#lookup-text').value = 'hobbit'; click($('#lookup-search')); await settle();
    click($('#lookup-results button')); await settle();
    $('#use-cover').checked = true;
    await row.beforeSave();
    assert.equal(uploads[0].alt, 'Cover of The Hobbit');
    assert.equal(added, 1);
  });

  it('the photo button can take the Mac button class', () => {
    mount({ pickClass: 'btn phone-pick' });
    assert.equal($('#lookup label.phone-pick').getAttribute('class'), 'btn phone-pick');
  });

  it('an unpaired phone is handed to onUnpaired', async () => {
    let msg = null;
    mount({ onUnpaired: (m) => { msg = m; } });
    responders[`POST ${BASE}`] = () => Response.json({ error: 'nope' }, { status: 401 });
    $('#lookup-text').value = 'x'; click($('#lookup-search')); await settle();
    assert.ok(msg);
  });
});
