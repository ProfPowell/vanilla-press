import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvColumns, exportRows, autoMapping, planImport, addChoicePaths } from '../../src/catalogs/csv-items.js';
import { AGENCIES } from '../../src/catalogs/grading.js';
import { findChoice, validateDesign } from '../../src/catalogs/model.js';

const coins = () => ({
  fields: [
    { id: 'f_year', label: 'Year', type: 'number', level: 'public' },
    { id: 'f_paid', label: 'Paid', type: 'money', level: 'private', total: true },
    { id: 'f_region', label: 'Region', type: 'choice', level: 'public', options: ['NTSC-U', 'PAL'] },
    { id: 'f_when', label: 'Acquired', type: 'date', level: 'friends' },
    { id: 'f_cib', label: 'Complete', type: 'bool', level: 'public' },
    { id: 'f_site', label: 'Site', type: 'url', level: 'public' },
    { id: 'f_note', label: 'Note', type: 'text', level: 'public' },
  ],
  lists: [{
    id: 'l_den', label: 'Denomination',
    choices: [{
      id: 'c_1', label: '1¢', children: [
        { id: 'c_lin', label: 'Lincoln', children: [{ id: 'c_wheat', label: 'Wheat', children: [] }] },
      ],
    }, { id: 'c_5', label: '5¢', children: [{ id: 'c_buf', label: 'Buffalo', children: [] }] }],
  }],
  grading: { level: 'public', agencies: ['pcgs', 'ngc'] },
  sort: ['title', 'added'],
});

const item = (over = {}) => ({
  id: 'item_a', title: 'Buffalo nickel', status: 'published', access: 'public', rating: 4, description: 'Nice',
  video: '', links: [{ label: 'PCGS', url: 'https://pcgs.com/x' }], tags: ['nickel', 'west'],
  categories: { l_den: ['c_buf'] }, grade: { agency: 'pcgs', value: 'VF-20', extras: { cac: true }, other: '' },
  fields: { f_year: 1913, f_paid: 12.5, f_region: 'PAL', f_when: '2024-05-01', f_cib: true, f_note: 'Type 1' },
  photos: [], ...over,
});

const ctx = (extra = {}) => ({ design: coins(), items: [item()], agencies: AGENCIES, ...extra });
const plan = (rows, extra = {}) => {
  const columns = csvColumns(coins(), AGENCIES);
  return planImport({ ...ctx(extra), rows, mapping: extra.mapping ?? autoMapping(rows[0], columns) });
};
const header = (keys) => {
  const cols = csvColumns(coins(), AGENCIES);
  return keys.map((k) => cols.find((c) => c.key === k).header);
};

test('csvColumns: ID, item columns, a column per list and field, grade columns with the agencies’ extras', () => {
  const cols = csvColumns(coins(), AGENCIES);
  const headers = cols.map((c) => c.header);
  for (const h of ['ID', 'Title', 'Status', 'Who can see it', 'Rating', 'Description', 'Tags', 'Denomination', 'Year', 'Paid',
    'Grading company', 'Grade', 'Grade: CAC sticker', 'Grade note', 'Video', 'Links']) assert.ok(headers.includes(h), h);
  assert.equal(new Set(headers.map((h) => h.toLowerCase())).size, headers.length, 'headers are unique');
  assert.equal(cols.find((c) => c.key === 'status').importable, false);
  assert.equal(cols.find((c) => c.key === 'field:f_paid').level, 'private');
});

test('csvColumns: a field named like a built-in column gets a distinct header', () => {
  const design = coins();
  design.fields.push({ id: 'f_t', label: 'Title', type: 'text', level: 'public' });
  const headers = csvColumns(design, AGENCIES).map((c) => c.header);
  assert.equal(headers.filter((h) => /^title/i.test(h)).length, 2);
  assert.equal(new Set(headers.map((h) => h.toLowerCase())).size, headers.length);
});

test('exportRows writes readable values, only the chosen columns, in order', () => {
  const keys = ['id', 'title', 'status', 'access', 'rating', 'tags', 'list:l_den', 'field:f_year', 'field:f_paid', 'field:f_cib',
    'grade.agency', 'grade.value', 'grade.extra:cac', 'links'];
  const rows = exportRows({ ...ctx(), keys });
  assert.deepEqual(rows[0], header(keys));
  assert.deepEqual(rows[1], ['item_a', 'Buffalo nickel', 'Published', 'Public', '4', 'nickel, west', '5¢ > Buffalo', '1913', '12.5', 'yes',
    'PCGS', 'VF-20', 'yes', 'PCGS | https://pcgs.com/x']);
});

test('export then import of the same file changes nothing', () => {
  const columns = csvColumns(coins(), AGENCIES);
  const rows = exportRows({ ...ctx(), keys: columns.map((c) => c.key) });
  const p = planImport({ ...ctx(), rows, mapping: autoMapping(rows[0], columns) });
  assert.deepEqual(p.problems, []);
  assert.equal(p.rows[0].action, 'same', JSON.stringify(p.rows[0]));
  assert.deepEqual(p.counts, { create: 0, update: 0, same: 1, error: 0 });
});

test('autoMapping matches headers by name, ignoring case and punctuation, with a few common names', () => {
  const cols = csvColumns(coins(), AGENCIES);
  assert.deepEqual(autoMapping(['name', 'YEAR', 'grading_company', 'Notes', 'Mystery', 'Status'], cols),
    ['title', 'field:f_year', 'grade.agency', 'description', null, null]);
});

test('a row without an ID is a new draft; values are parsed by type', () => {
  const p = plan([
    ['Title', 'Year', 'Paid', 'Acquired', 'Complete', 'Region', 'Denomination', 'Tags', 'Rating', 'Who can see it'],
    ['Wheat cent', '1,909', '$1,200.50', '3/7/2021', 'Y', 'pal', '1¢ > lincoln > wheat', 'cent, wheat, cent', '5', 'friends'],
  ]);
  const r = p.rows[0];
  assert.equal(r.action, 'create', JSON.stringify(r.errors));
  assert.equal(r.row, 2);
  assert.deepEqual(r.values.fields, { f_year: 1909, f_paid: 1200.5, f_when: '2021-03-07', f_cib: true, f_region: 'PAL' });
  assert.deepEqual(r.values.categories, { l_den: ['c_wheat'] });
  assert.deepEqual(r.values.tags, ['cent', 'wheat']);
  assert.equal(r.values.rating, 5);
  assert.equal(r.values.access, 'friends');
  assert.equal('status' in r.values, false, 'status is never set from a file');
});

test('a row with an ID updates only the columns in the file; an empty cell clears its value', () => {
  const p = plan([['ID', 'Year', 'Note', 'Rating'], ['item_a', '1914', '', '']]);
  const r = p.rows[0];
  assert.equal(r.action, 'update');
  assert.deepEqual(r.changes.sort(), ['Note', 'Rating', 'Year']);
  assert.equal(r.published, true, 'the item is published: the site changes when it is published again');
  assert.deepEqual(r.values.fields, { f_year: 1914, f_paid: 12.5, f_region: 'PAL', f_when: '2024-05-01', f_cib: true });
  assert.equal(r.values.rating, null);
  assert.equal('title' in r.values, false);
  assert.equal('tags' in r.values, false);
});

test('rows with problems are errors with reasons; the others still go', () => {
  const p = plan([
    ['ID', 'Title', 'Year', 'Region', 'Acquired', 'Rating', 'Site', 'Who can see it'],
    ['item_nope', 'X', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', ''],
    ['', 'Bad year', 'nineteen', '', '', '', '', ''],
    ['', 'Bad choice', '', 'SECAM', '', '', '', ''],
    ['', 'Bad date', '', '', '2021-02-30', '', '', ''],
    ['', 'Bad rating', '', '', '', '7', '', ''],
    ['', 'Bad link', '', '', '', '', 'ftp://x', ''],
    ['', 'Bad level', '', '', '', '', '', 'secret'],
    ['', 'Fine', '1900', '', '', '', '', ''],
    ['item_a', 'Twice', '', '', '', '', '', ''],
    ['item_a', 'Twice again', '', '', '', '', '', ''],
  ]);
  const errs = p.rows.map((r) => [r.action, r.errors.join(' ')]);
  assert.match(errs[0][1], /No item with ID "item_nope"/);
  assert.match(errs[1][1], /title/i);
  assert.match(errs[2][1], /Year/);
  assert.match(errs[3][1], /Region/);
  assert.match(errs[4][1], /Acquired/);
  assert.match(errs[5][1], /Rating/);
  assert.match(errs[6][1], /Site/);
  assert.match(errs[7][1], /Who can see it/);
  assert.equal(errs[8][0], 'create');
  assert.equal(errs[9][0], 'update');
  assert.equal(errs[10][0], 'error');
  assert.match(errs[10][1], /ID "item_a" is also on row 11/);
  assert.equal(p.counts.error, 9);
});

test('unknown category paths are offered as new choices, once each; the rows use them', () => {
  const p = plan([['Title', 'Denomination'], ['A', '5¢ > Jefferson; 1¢ > Lincoln'], ['B', '5¢ > jefferson'], ['C', '10¢ > Mercury']]);
  assert.deepEqual(p.newChoices.map((c) => c.path.join(' > ')), ['5¢ > Jefferson', '10¢ > Mercury']);
  assert.equal(p.rows[0].action, 'create');
  const design = addChoicePaths(coins(), p.newChoices);
  assert.deepEqual(validateDesign(design), [], 'no two names side by side differ only in capitals');
  const again = planImport({ ...ctx(), design, rows: [['Title', 'Denomination'], ['A', '5¢ > Jefferson; 1¢ > Lincoln'], ['C', '10¢ > Mercury']], mapping: ['title', 'list:l_den'] });
  assert.deepEqual(again.newChoices, []);
  const [jeff, lin] = again.rows[0].values.categories.l_den;
  assert.deepEqual(findChoice(design, 'l_den', jeff).path, ['5¢', 'Jefferson']);
  assert.equal(lin, 'c_lin');
  assert.deepEqual(findChoice(design, 'l_den', again.rows[1].values.categories.l_den[0]).path, ['10¢', 'Mercury']);
});

test('without new choices, unknown paths are left off the row with a warning', () => {
  const columns = csvColumns(coins(), AGENCIES);
  const rows = [['Title', 'Denomination'], ['A', '5¢ > Jefferson; 1¢ > Lincoln']];
  const p = planImport({ ...ctx(), rows, mapping: autoMapping(rows[0], columns), createChoices: false });
  assert.equal(p.rows[0].action, 'create');
  assert.deepEqual(p.rows[0].values.categories, { l_den: ['c_lin'] });
  assert.match(p.rows[0].warnings.join(' '), /5¢ > Jefferson/);
});

test('a new category name over 50 characters is a row error', () => {
  const p = plan([['Title', 'Denomination'], ['A', `5¢ > ${'x'.repeat(51)}`]]);
  assert.equal(p.rows[0].action, 'error');
  assert.match(p.rows[0].errors.join(' '), /50 characters/);
  assert.deepEqual(p.newChoices, []);
});

test('grades: company by name or id, grade from its scale, extras; unknown ones are errors', () => {
  const p = plan([
    ['Title', 'Grading company', 'Grade', 'Grade: CAC sticker'],
    ['A', 'ngc', 'ms-65', 'no'],
    ['B', 'PSA', '10', ''],
    ['C', 'PCGS', 'MS-99', ''],
    ['D', '', 'MS-65', ''],
    ['E', '', '', ''],
  ]);
  assert.deepEqual(p.rows[0].values.grade, { agency: 'ngc', value: 'MS-65', extras: { cac: false }, other: '' });
  assert.match(p.rows[1].errors.join(' '), /PSA/);
  assert.match(p.rows[2].errors.join(' '), /MS-99/);
  assert.match(p.rows[3].errors.join(' '), /company/i);
  assert.equal(p.rows[4].values.grade, null);
  const bgs = { ...coins(), grading: { level: 'public', agencies: ['bgs'] } };
  const cols = csvColumns(bgs, AGENCIES);
  const rows = [['Title', 'Grading company', 'Grade', 'Grade: Centering'], ['F', 'BGS', '9.5', '9']];
  const b = planImport({ design: bgs, items: [], agencies: AGENCIES, rows, mapping: autoMapping(rows[0], cols) });
  assert.deepEqual(b.rows[0].values.grade, { agency: 'bgs', value: '9.5', extras: { centering: 9 }, other: '' });
});

test('mapping problems: a column chosen twice, or nothing matched', () => {
  const rows = [['A', 'B'], ['1', '2']];
  assert.match(planImport({ ...ctx(), rows, mapping: ['title', 'title'] }).problems.join(' '), /twice/);
  assert.match(planImport({ ...ctx(), rows, mapping: [null, null] }).problems.join(' '), /No columns/);
  assert.match(planImport({ ...ctx(), rows, mapping: ['status', null] }).problems.join(' '), /can’t be imported|No columns/);
  assert.match(planImport({ ...ctx(), rows: [['A']], mapping: ['title'] }).problems.join(' '), /no rows/i);
});

test('links and video: one link per line or separated by semicolons, http(s) only', () => {
  const p = plan([['ID', 'Links', 'Video'], ['item_a', 'Shop | https://a.example/x\nhttps://b.example', 'https://youtu.be/x']]);
  assert.deepEqual(p.rows[0].values.links, [{ label: 'Shop', url: 'https://a.example/x' }, { label: '', url: 'https://b.example' }]);
  assert.equal(p.rows[0].values.video, 'https://youtu.be/x');
  const bad = plan([['ID', 'Links'], ['item_a', 'Shop | javascript:alert(1)']]);
  assert.equal(bad.rows[0].action, 'error');
});

test('a category cell with no names in it never stores an empty id, and keeps what the item had', () => {
  const p = plan([['ID', 'Denomination'], ['item_a', ' > ']]);
  assert.notEqual(p.rows[0].action, 'error');
  assert.equal('categories' in p.rows[0].values, false);
  assert.match(p.rows[0].warnings.join(' '), /Denomination/);
});

test('without new categories, a cell where nothing matches keeps the item\u2019s categories', () => {
  const columns = csvColumns(coins(), AGENCIES);
  const rows = [['ID', 'Denomination'], ['item_a', '5¢ > Bufalo']];
  const p = planImport({ ...ctx(), rows, mapping: autoMapping(rows[0], columns), createChoices: false });
  assert.equal(p.rows[0].action, 'same');
  assert.match(p.rows[0].warnings.join(' '), /Bufalo/);
});

test('a single name finds its choice anywhere in the list when only one has it', () => {
  const p = plan([['Title', 'Denomination'], ['A', 'buffalo']]);
  assert.deepEqual(p.rows[0].values.categories, { l_den: ['c_buf'] });
  assert.deepEqual(p.newChoices, []);
});

test('rows with problems add no new categories', () => {
  const p = plan([['Title', 'Denomination', 'Year'], ['A', '10¢ > Mercury', 'nineteen']]);
  assert.equal(p.rows[0].action, 'error');
  assert.deepEqual(p.newChoices, []);
});

test('dates: a column with a day over 12 first is read day/month; all-ambiguous is month/day with a note', () => {
  const dm = plan([['Title', 'Acquired'], ['A', '01/05/2024'], ['B', '13/05/2024']]);
  assert.equal(dm.rows[0].values.fields.f_when, '2024-05-01');
  assert.equal(dm.rows[1].values.fields.f_when, '2024-05-13');
  assert.match(dm.notes.join(' '), /day\/month/);
  const md = plan([['Title', 'Acquired'], ['A', '03/07/2021']]);
  assert.equal(md.rows[0].values.fields.f_when, '2021-03-07');
  assert.match(md.notes.join(' '), /month\/day/);
});

test('numbers: a decimal comma is read as one, a thousands comma as that', () => {
  const p = plan([['Title', 'Year', 'Paid'], ['A', '1,909', '12,50'], ['B', '', '1,5']]);
  assert.equal(p.rows[0].values.fields.f_year, 1909);
  assert.equal(p.rows[0].values.fields.f_paid, 12.5);
  assert.equal(p.rows[1].values.fields.f_paid, 1.5);
});

test('round trip keeps links with ";" in a label, a label with no address, a video without a scheme, and padded text', () => {
  const it = item({
    links: [{ label: 'Shop; eBay', url: 'https://ebay.example/x' }, { label: 'Todo', url: '' }],
    video: 'youtu.be/abc', fields: { ...item().fields, f_note: '  007' },
  });
  const columns = csvColumns(coins(), AGENCIES);
  const rows = exportRows({ design: coins(), items: [it], agencies: AGENCIES, keys: columns.map((c) => c.key) });
  const p = planImport({ design: coins(), items: [it], agencies: AGENCIES, rows, mapping: autoMapping(rows[0], columns) });
  assert.equal(p.rows[0].action, 'same', JSON.stringify(p.rows[0]));
});

test('tags split on commas only, as in the editor', () => {
  const p = plan([['Title', 'Tags'], ['A', 'a;b, c']]);
  assert.deepEqual(p.rows[0].values.tags, ['a;b', 'c']);
});

test('a grade note without a grading company is a row error, not dropped', () => {
  const p = plan([['Title', 'Grading company', 'Grade note'], ['A', '', 'cleaned']]);
  assert.equal(p.rows[0].action, 'error');
  assert.match(p.rows[0].errors.join(' '), /company/i);
});

test('row numbers are the file\u2019s lines when the rows carry them', () => {
  const rows = [['Title', 'Year'], ['A', 'x']];
  rows[1].line = 7;
  const p = planImport({ ...ctx(), rows, mapping: ['title', 'field:f_year'] });
  assert.equal(p.rows[0].row, 7);
});

test('a new row titled like an existing item is noted: re-importing without the ID column makes copies', () => {
  const p = plan([['Title'], ['Buffalo nickel']]);
  assert.equal(p.rows[0].action, 'create');
  assert.match(p.rows[0].warnings.join(' '), /already/);
});
