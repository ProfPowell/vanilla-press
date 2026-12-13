import { test } from 'node:test';
import assert from 'node:assert/strict';
import { designFromTemplate } from '../../src/catalogs/templates.js';
import { lookupKind, fillFromMatch, SYSTEM_ALIASES, GENRE_ALIASES } from '../../src/catalogs/lookup-fill.js';

const fid = (d, label) => d.fields.find((f) => f.label === label).id;
const lid = (d, label) => d.lists.find((l) => l.label === label).id;
const cid = (d, listLabel, label) => {
  const walk = (cs) => { for (const c of cs) { if (c.label === label) return c.id; const r = walk(c.children ?? []); if (r) return r; } };
  return walk(d.lists.find((l) => l.label === listLabel).choices);
};

function booksWithYear() {
  const d = designFromTemplate('books');
  d.fields.push({ id: 'f_year', label: 'Year', type: 'number', level: 'public' });
  return d;
}
const hobbit = {
  source: 'openlibrary', id: 'x', title: 'The Hobbit', line: '', hasCover: false, credit: '',
  fields: { Author: 'J.R.R. Tolkien', ISBN: '9780547928227', Publisher: 'Mariner', Year: '1937', Binding: 'Paperback', Pages: 300 },
  lists: { Genre: ['Fantasy', 'Dragons'] },
};

test('empty draft + match fills title and fields in design order', () => {
  const d = booksWithYear();
  const draft = { title: '', fields: {}, categories: {}, photos: ['p'] };
  const r = fillFromMatch(d, draft, hobbit);
  assert.equal(r.draft.title, 'The Hobbit');
  assert.equal(r.draft.fields[fid(d, 'Author')], 'J.R.R. Tolkien');
  assert.equal(r.draft.fields.f_year, 1937);
  assert.equal(r.draft.fields[fid(d, 'Binding')], 'Paperback');
  assert.deepEqual(r.draft.categories[lid(d, 'Genre')], [cid(d, 'Genre', 'Fantasy')]);
  assert.deepEqual(r.draft.photos, ['p']);
  assert.deepEqual(r.filled, ['Title', 'Author', 'ISBN', 'Publisher', 'Binding', 'Year', 'Genre']);
  assert.deepEqual(r.notInLists, [], 'book subjects are not reported');
  assert.deepEqual(draft, { title: '', fields: {}, categories: {}, photos: ['p'] });
});

test('a second fill never replaces what is on the form', () => {
  const d = booksWithYear();
  const first = fillFromMatch(d, { title: '', fields: { [fid(d, 'Author')]: 'Typed' } }, hobbit).draft;
  first.fields.f_year = 1999; first.title = 'My title';
  const second = fillFromMatch(d, first, { ...hobbit, title: 'Other', fields: { Author: 'Z', Year: 2001, ISBN: '1' } });
  assert.equal(second.draft.fields[fid(d, 'Author')], 'Typed');
  assert.equal(second.draft.fields.f_year, 1999);
  assert.equal(second.draft.title, 'My title');
  assert.equal(second.draft.fields[fid(d, 'ISBN')], '9780547928227');
  assert.deepEqual(second.filled, []);
});

test('zero and false are not empty', () => {
  const d = booksWithYear();
  const r = fillFromMatch(d, { title: ' ', fields: { f_year: 0 } }, hobbit);
  assert.equal(r.draft.fields.f_year, 0);
  assert.equal(r.draft.title, 'The Hobbit');
});

test('a choice field is set only to one of its options', () => {
  const d = designFromTemplate('books');
  const bad = fillFromMatch(d, { title: 'x', fields: {} }, { ...hobbit, fields: { Binding: 'Spiral' } });
  assert.equal(bad.draft.fields[fid(d, 'Binding')], undefined);
  const ok = fillFromMatch(d, { title: 'x', fields: {} }, { ...hobbit, fields: { Binding: 'hardcover' } });
  assert.equal(ok.draft.fields[fid(d, 'Binding')], 'Hardcover');
});

test('games: aliases pick the deepest System choice', () => {
  const d = designFromTemplate('retro-games');
  const m = { ...hobbit, source: 'igdb', fields: {}, lists: { System: ['Nintendo Entertainment System', 'NES'], Genre: ['Metroidvania', 'platform'] } };
  const r = fillFromMatch(d, { title: '', fields: {}, categories: {} }, m);
  assert.deepEqual(r.draft.categories[lid(d, 'System')], [cid(d, 'System', 'NES')]);
  assert.deepEqual(r.draft.categories[lid(d, 'Genre')], [cid(d, 'Genre', 'Platformer')]);
  assert.deepEqual(r.notInLists, ['Metroidvania']);
  assert.equal(SYSTEM_ALIASES['super nintendo entertainment system'], 'SNES');
  assert.equal(GENRE_ALIASES['role-playing (rpg)'], 'Role-playing');
});

test('an ambiguous name under two parents is unsure unless a value disambiguates', () => {
  const d = designFromTemplate('retro-games');
  const sys = d.lists.find((l) => l.label === 'System');
  sys.choices.push({ id: 'c_x', label: 'Other maker', children: [{ id: 'c_gb2', label: 'Game Boy', children: [] }] });
  const m = { ...hobbit, fields: {}, lists: { System: ['Game Boy'] } };
  const r = fillFromMatch(d, { title: 'x', fields: {}, categories: {} }, m);
  assert.equal(r.draft.categories[sys.id], undefined);
  assert.deepEqual(r.filled, []);
  assert.deepEqual(r.unsure, ['Game Boy']);
  const r2 = fillFromMatch(d, { title: 'x', fields: {}, categories: {} }, { ...m, fields: { Publisher: 'Nintendo' } });
  assert.deepEqual(r2.draft.categories[sys.id], [cid(d, 'System', 'Game Boy')]);
  assert.deepEqual(r2.unsure, []);
});

test('a list with a pick is untouched; absent labels are skipped', () => {
  const d = designFromTemplate('retro-games');
  const draft = { title: 'x', fields: {}, categories: { [lid(d, 'System')]: ['c_q63k20kitg'] } };
  const r = fillFromMatch(d, draft, { ...hobbit, fields: { Author: 'nobody' }, lists: { System: ['SNES'] } });
  assert.deepEqual(r.draft.categories[lid(d, 'System')], ['c_q63k20kitg']);
  assert.deepEqual(r.filled, []);
  assert.deepEqual(r.notInLists, []);
});

test('lookupKind', () => {
  assert.equal(lookupKind({ template: 'books', design: { fields: [], lists: [], lookup: 'off' } }), null);
  assert.equal(lookupKind({ template: 'comics', design: {} }), null);
  assert.equal(lookupKind({ template: null, design: { lookup: 'games' } }), 'games');
  assert.equal(lookupKind({ template: 'books', design: {} }), 'books');
  assert.equal(lookupKind({ template: 'retro-games', design: {} }), 'games');
  assert.equal(lookupKind(null), null);
});

const blank = () => ({ title: 'x', fields: {}, categories: {} });
const gm = (lists, fields = {}) => ({ ...hobbit, fields, lists });

test('a multi-platform match picks no System and lists the candidates', () => {
  const d = designFromTemplate('retro-games');
  const r = fillFromMatch(d, blank(), gm({ System: ['Game Boy Advance', 'NES', 'Nintendo Switch'] }));
  assert.equal(r.draft.categories[lid(d, 'System')], undefined);
  assert.deepEqual(r.filled, []);
  assert.deepEqual(r.unsure, ['Game Boy Advance', 'NES']);
  assert.deepEqual(r.notInLists, []);
});

test('two names for one platform pick it; none matching reports notInLists', () => {
  const d = designFromTemplate('retro-games');
  const r = fillFromMatch(d, blank(), gm({ System: ['Nintendo Entertainment System', 'NES'] }));
  assert.deepEqual(r.draft.categories[lid(d, 'System')], [cid(d, 'System', 'NES')]);
  assert.deepEqual(r.unsure, []);
  const n = fillFromMatch(d, blank(), gm({ System: ['Nintendo Switch'] }));
  assert.deepEqual(n.notInLists, ['Nintendo Switch']);
  assert.deepEqual(n.unsure, []);
});

test('an ambiguous name alongside a match is still reported', () => {
  const d = designFromTemplate('retro-games');
  d.lists.find((l) => l.label === 'Genre').choices.push(
    { id: 'c_a', label: 'Party', children: [] },
  );
  const sys = d.lists.find((l) => l.label === 'System');
  sys.choices.push({ id: 'c_x', label: 'Other maker', children: [{ id: 'c_gb2', label: 'Game Boy', children: [] }] });
  const r = fillFromMatch(d, blank(), gm({ System: ['NES', 'Game Boy'] }));
  assert.equal(r.draft.categories[sys.id], undefined);
  assert.deepEqual(r.unsure.sort(), ['Game Boy', 'NES']);
  const g = d.lists.find((l) => l.label === 'Genre');
  g.choices.push({ id: 'c_p', label: 'Puzzle', children: [{ id: 'c_p2', label: 'Dup', children: [] }] },
    { id: 'c_q', label: 'Other', children: [{ id: 'c_q2', label: 'Dup', children: [] }] });
  const r2 = fillFromMatch(d, blank(), gm({ Genre: ['Fighting', 'Dup'] }));
  assert.deepEqual(r2.draft.categories[g.id], [cid(d, 'Genre', 'Fighting')]);
  assert.deepEqual(r2.unsure, ['Dup']);
});

test('disambiguation is whole-word on strings only; numbers skip booleans and arrays', () => {
  const d = designFromTemplate('retro-games');
  const sys = d.lists.find((l) => l.label === 'System');
  sys.choices.push({ id: 'c_x', label: 'Sega', children: [{ id: 'c_gb2', label: 'Game Boy', children: [] }] });
  // 'Nintendo' only appears inside another word: not a match
  const r = fillFromMatch(d, blank(), gm({ System: ['Game Boy'] }, { Publisher: 'Nintendos' }));
  assert.deepEqual(r.unsure, ['Game Boy']);
  const yr = fid(d, 'Year');
  for (const bad of [true, [1990], '']) {
    const x = fillFromMatch(d, blank(), gm({}, { Year: bad }));
    assert.equal(x.draft.fields[yr], undefined);
  }
  assert.equal(fillFromMatch(d, blank(), gm({}, { Year: '1990' })).draft.fields[yr], 1990);
});
