import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from '../../src/store/migrate.js';
import { createCatalog, createItem } from '../../src/store/catalogs.js';
import { itemCardWarnings } from '../../src/catalogs/cards.js';

const design = { fields: [], lists: [], grading: null, sort: ['title'] };
const card = (item, catalog = 'art') => ({ type: 'component', tag: 'item-card', attrs: { catalog, item } });

function mk() {
  const db = new Database(':memory:');
  migrate(db);
  const cat = createCatalog(db, { title: 'Art', template: 'art', design });
  createItem(db, cat.id, { title: 'Pedernal', status: 'published', access: 'public' });
  createItem(db, cat.id, { title: 'Draft one', status: 'draft' });
  createItem(db, cat.id, { title: 'Secret', status: 'published', access: 'private' });
  return db;
}

test('reports draft, higher-level and missing cards, in document order', () => {
  const db = mk();
  const blocks = [card('pedernal'), card('draft-one'), card('secret'), card('gone')];
  assert.deepEqual(itemCardWarnings(db, blocks, 'public'), [
    { catalog: 'art', item: 'draft-one', reason: 'draft', title: 'Draft one' },
    { catalog: 'art', item: 'secret', reason: 'higher-level', title: 'Secret' },
    { catalog: 'art', item: 'gone', reason: 'missing' },
  ]);
});

test('finds nested cards; a private post does not warn about a private item', () => {
  const db = mk();
  const blocks = [{ type: 'callout', children: [{ type: 'component', tag: 'x', attrs: {}, children: [card('secret')] }] }];
  assert.equal(itemCardWarnings(db, blocks, 'public').length, 1);
  assert.deepEqual(itemCardWarnings(db, blocks, 'private'), []);
});

test('an unknown catalog is missing', () => {
  const db = mk();
  assert.deepEqual(itemCardWarnings(db, [card('x', 'nope')], 'public'), [{ catalog: 'nope', item: 'x', reason: 'missing' }]);
});

test('a catalog level above the post counts: the higher of catalog and item access', () => {
  const db = mk();
  const cat = createCatalog(db, { title: 'Friends', template: 'art', design, access: 'friends' });
  createItem(db, cat.id, { title: 'Shared', status: 'published', access: 'public' });
  const blocks = [card('shared', 'friends')];
  assert.deepEqual(itemCardWarnings(db, blocks, 'public'), [{ catalog: 'friends', item: 'shared', reason: 'higher-level', title: 'Shared' }]);
  assert.deepEqual(itemCardWarnings(db, blocks, 'friends'), []);
});

test('the level of the section the catalog lives in counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vp-cards-'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config/sections.json'), JSON.stringify([{ id: 'collections', access: 'private' }, { id: 'art' }]));
  const db = mk();
  // An unsectioned catalog lives in Collections, which is private here.
  const coins = createCatalog(db, { title: 'Coins', template: null, design });
  createItem(db, coins.id, { title: 'Penny', status: 'published', access: 'public' });
  // A sectioned catalog in a public section does not warn.
  const art = createCatalog(db, { title: 'Sky', template: 'art', design, section: 'art' });
  createItem(db, art.id, { title: 'Cloud', status: 'published', access: 'public' });
  const blocks = [card('penny', 'coins'), card('cloud', 'sky')];
  assert.deepEqual(itemCardWarnings(db, blocks, 'public', dir), [{ catalog: 'coins', item: 'penny', reason: 'higher-level', title: 'Penny' }]);
  assert.deepEqual(itemCardWarnings(db, blocks, 'private', dir), []);
});

test('a half-filled card (catalog chosen, no item) is reported as missing with an empty item', () => {
  const db = mk();
  const half = (attrs) => ({ type: 'component', tag: 'item-card', attrs });
  assert.deepEqual(itemCardWarnings(db, [half({ catalog: 'art' })], 'public'), [{ catalog: 'art', item: '', reason: 'missing' }]);
  assert.deepEqual(itemCardWarnings(db, [half({ catalog: 'art', item: '' }), half({ catalog: 'art' })], 'public'), [{ catalog: 'art', item: '', reason: 'missing' }]);
  assert.deepEqual(itemCardWarnings(db, [half({})], 'public'), [], 'nothing chosen at all: no warning');
});
