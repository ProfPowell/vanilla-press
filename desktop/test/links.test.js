import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAppUrl } from '../lib/links.js';

const origin = 'http://127.0.0.1:3017';
const pages = join(dirname(fileURLToPath(import.meta.url)), '..', 'pages');

test('the app origin stays in the window', () => {
  assert.equal(isAppUrl('http://127.0.0.1:3017/editor/', origin), true);
});

test('the preview on its own port opens in the browser', () => {
  assert.equal(isAppUrl('http://127.0.0.1:4100/', origin), false);
});

test('the live site opens in the browser', () => {
  assert.equal(isAppUrl('https://thomasapowell.com/', origin), false);
});

test('localhost is a different origin', () => {
  assert.equal(isAppUrl('http://localhost:3017/', origin), false);
});

test("the shell's own pages stay in the window", () => {
  assert.equal(isAppUrl(pathToFileURL(join(pages, 'stopped.html')).href, origin), true);
  assert.equal(isAppUrl(pathToFileURL(join(pages, 'starting.html')).href + '?x=1', origin), true);
});

test('other file: urls and junk do not', () => {
  assert.equal(isAppUrl('file:///etc/passwd', origin), false);
  assert.equal(isAppUrl(pathToFileURL(join(pages, '..', 'main.js')).href, origin), false);
  assert.equal(isAppUrl('not a url', origin), false);
  assert.equal(isAppUrl('http://127.0.0.1:3017/', null), false);
});
