import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveAccess, flattenChoices, parseRoute, routeHash, defaultTitle, fieldValue, fieldText, itemBody, findItems, guessPhoneName, photoForm,
} from '../../app/phone/capture-model.js';

describe('phone capture model', () => {
  it('photos go up at the higher of the item’s and the collection’s level; unknown is private', () => {
    assert.equal(effectiveAccess(undefined, 'public'), 'public');
    assert.equal(effectiveAccess('public', 'friends'), 'friends');
    assert.equal(effectiveAccess('private', 'friends'), 'private');
    assert.equal(effectiveAccess('public', 'secret'), 'private');
    assert.equal(effectiveAccess('toString', 'public'), 'private');
  });

  it('flattens nested choices with their path', () => {
    const choices = [{ id: 'c1', label: 'Nintendo', children: [{ id: 'c2', label: 'NES' }] }, { id: 'c3', label: 'Sega' }];
    assert.deepEqual(flattenChoices(choices), [['c1', 'Nintendo'], ['c2', 'Nintendo › NES'], ['c3', 'Sega']]);
    assert.deepEqual(flattenChoices(undefined), []);
  });

  it('routes round-trip through the hash, ids encoded', () => {
    const cases = [
      { view: 'sites' },
      { view: 'catalogs', siteId: 'my site' },
      { view: 'items', siteId: 's', catalogId: 'cat_1' },
      { view: 'new', siteId: 's', catalogId: 'cat_1' },
      { view: 'item', siteId: 's', catalogId: 'cat_1', itemId: 'item/2' },
    ];
    for (const r of cases) assert.deepEqual(parseRoute(routeHash(r)), r);
    assert.deepEqual(parseRoute(''), { view: 'sites' });
    assert.deepEqual(parseRoute('#/s/%E0%A4%A'), { view: 'catalogs', siteId: '%E0%A4%A' });
  });

  it('an empty title becomes a dated phone capture title', () => {
    const d = new Date(2026, 11, 5, 14, 32);
    assert.equal(defaultTitle(d), 'Phone capture, Dec 5 2:32 PM');
    assert.equal(itemBody({ title: '  ' }, d).title, 'Phone capture, Dec 5 2:32 PM');
  });

  it('field values: numbers and money parsed, yes/no as booleans, empty dropped', () => {
    assert.equal(fieldValue({ type: 'money' }, '$1,250.50'), 1250.5);
    assert.equal(fieldValue({ type: 'number' }, '1987'), 1987);
    assert.equal(fieldValue({ type: 'number' }, 'abc'), 'abc');
    assert.equal(fieldValue({ type: 'bool' }, 'yes'), true);
    assert.equal(fieldValue({ type: 'bool' }, 'no'), false);
    assert.equal(fieldValue({ type: 'text' }, '  '), undefined);
    assert.equal(fieldValue({ type: 'date' }, '2026-12-05'), '2026-12-05');
    assert.equal(fieldText({ type: 'bool' }, false), 'no');
    assert.equal(fieldText({ type: 'number' }, 0), '0');
    assert.equal(fieldText({ type: 'text' }, null), '');
  });

  it('the body carries only what the phone edits, with a main photo and clean tags', () => {
    const body = itemBody({
      title: 'Zelda', slug: 'zelda', access: 'private', links: [{ url: 'x' }], video: 'v',
      photos: [{ file: 'a.jpg', main: false }, { file: 'b.jpg', main: false }],
      categories: { l1: ['c1'], l2: [] }, fields: { f1: 'NTSC', f2: undefined, f3: '' },
      tags: [' nes ', 'nes', '', 'cart'], rating: 4, description: 'Gold cart', grade: { agency: '', value: '' },
    });
    assert.deepEqual(Object.keys(body).sort(), ['categories', 'description', 'fields', 'grade', 'photos', 'rating', 'tags', 'title']);
    assert.deepEqual(body.photos, [{ file: 'a.jpg', main: true }, { file: 'b.jpg', main: false }]);
    assert.deepEqual(body.categories, { l1: ['c1'] });
    assert.deepEqual(body.fields, { f1: 'NTSC' });
    assert.deepEqual(body.tags, ['nes', 'cart']);
    assert.equal(body.grade, null);
  });

  it('finds items newest first by title or tag', () => {
    const items = [
      { title: 'Zelda', tags: ['nes'], updated: '2026-12-01' },
      { title: 'Sonic', tags: ['genesis'], updated: '2026-12-03' },
    ];
    assert.deepEqual(findItems(items, '').map((i) => i.title), ['Sonic', 'Zelda']);
    assert.deepEqual(findItems(items, 'NES').map((i) => i.title), ['Sonic', 'Zelda'], 'genesis contains nes');
    assert.deepEqual(findItems(items, 'ZEL').map((i) => i.title), ['Zelda']);
    assert.deepEqual(findItems(items, 'son').map((i) => i.title), ['Sonic']);
  });

  it('guesses a name for the phone', () => {
    assert.equal(guessPhoneName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)'), 'iPhone');
    assert.equal(guessPhoneName('Mozilla/5.0 (Linux; Android 15)'), 'Android phone');
    assert.equal(guessPhoneName(''), 'Phone');
  });

  it('a photo form carries the access, the credit and the alt text when given', () => {
    const file = new File(['x'], 'cover.jpg', { type: 'image/jpeg' });
    const plain = photoForm(file, 'friends');
    assert.equal(plain.get('access'), 'friends');
    assert.equal(plain.get('credit'), null);
    assert.equal(plain.get('alt'), null);
    const cover = photoForm(file, 'public', { site: 'Open Library' }, 'Cover of The Hobbit');
    assert.equal(cover.get('alt'), 'Cover of The Hobbit');
    assert.deepEqual(JSON.parse(cover.get('credit')), { site: 'Open Library' });
    assert.equal(cover.get('file').name, 'cover.jpg');
  });
});
