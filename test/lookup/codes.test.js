import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyQuery, isbn10to13, validEan } from '../../src/lookup/codes.js';

test('classifyQuery recognises ISBN-13, ISBN-10, UPC and titles', () => {
  assert.deepEqual(classifyQuery('978-0-261-10334-4'), { kind: 'isbn', isbn13: '9780261103344' });
  assert.deepEqual(classifyQuery('0 261 10334 2'), { kind: 'isbn', isbn13: '9780261103344' });
  assert.deepEqual(classifyQuery('080442957X'), { kind: 'isbn', isbn13: '9780804429573' });
  assert.deepEqual(classifyQuery('045496830434'), { kind: 'upc', code: '045496830434' });
  assert.deepEqual(classifyQuery('1984'), { kind: 'title', text: '1984' });
  assert.deepEqual(classifyQuery('  Zelda NES '), { kind: 'title', text: 'Zelda NES' });
});

test('classifyQuery rejects a wrong check digit and empty input', () => {
  assert.equal(classifyQuery('9780261103345').kind, 'bad');
  assert.match(classifyQuery('9780261103345').message, /check digit/i);
  assert.equal(classifyQuery('').kind, 'bad');
  assert.equal(classifyQuery('   ').kind, 'bad');
});

test('13 digits not starting 978/979 is a barcode, not an ISBN', () => {
  assert.deepEqual(classifyQuery('4006381333931'), { kind: 'upc', code: '4006381333931' });
});

test('isbn10to13 and validEan', () => {
  assert.equal(isbn10to13('0261103342'), '9780261103344');
  assert.equal(isbn10to13('0261103343'), null);
  assert.equal(isbn10to13('abc'), null);
  assert.equal(validEan('9780261103344'), true);
  assert.equal(validEan('9780261103345'), false);
  assert.equal(validEan('045496830434'), true);
  assert.equal(validEan('12ab'), false);
});
