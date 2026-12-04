import { test } from 'node:test';
import assert from 'node:assert/strict';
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
    { catalog: 'art', item: 'draft-one', reason: 'draft' },
    { catalog: 'art', item: 'secret', reason: 'higher-level' },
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
  assert.deepEqual(itemCardWarnings(db, blocks, 'public'), [{ catalog: 'friends', item: 'shared', reason: 'higher-level' }]);
  assert.deepEqual(itemCardWarnings(db, blocks, 'friends'), []);
});
