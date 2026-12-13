import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readBarcode } from '../../src/lookup/barcode.js';

const fx = (n) => new Uint8Array(readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url)));

test('reads an ISBN barcode from a JPEG', async () => {
  assert.equal(await readBarcode(fx('isbn-9780261103344.jpg')), '9780261103344');
});
test('reads a UPC-A barcode', async () => {
  assert.equal(await readBarcode(fx('upc-045496830434.jpg')), '045496830434');
});
test('an upside-down barcode is read', async () => {
  assert.equal(await readBarcode(fx('upside-down-isbn.jpg')), '9780261103344');
});
test('a photo with no barcode gives null', async () => {
  assert.equal(await readBarcode(fx('no-barcode.jpg')), null);
});
test('bytes that are not an image give null, never throw', async () => {
  assert.equal(await readBarcode(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(await readBarcode(new Uint8Array(0)), null);
});
test('loads the engine from disk', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network used'); };
  try {
    assert.equal(await readBarcode(fx('isbn-9780261103344.jpg')), '9780261103344');
  } finally { globalThis.fetch = real; }
});
