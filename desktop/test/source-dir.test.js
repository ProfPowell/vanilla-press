import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSourceDir } from '../lib/source-dir.js';

const base = { env: {}, isPackaged: false, resourcesPath: '/r', devDir: '/dev/repo/desktop' };
const read = (text) => () => text;

test('VP_SOURCE wins over everything', () => {
  assert.equal(resolveSourceDir({ ...base, env: { VP_SOURCE: '/x' }, isPackaged: true, readFile: read('{"sourceDir":"/y"}') }), '/x');
});

test('packaged reads source.json', () => {
  let path;
  const got = resolveSourceDir({ ...base, isPackaged: true, readFile: (p) => { path = p; return '{"sourceDir":"/y"}'; } });
  assert.equal(got, '/y');
  assert.equal(path, '/r/source.json');
});

test('dev falls back to the folder above desktop', () => {
  assert.equal(resolveSourceDir(base), '/dev/repo');
});

test('packaged with a missing source.json throws and names it', () => {
  const readFile = () => { throw new Error('ENOENT'); };
  assert.throws(() => resolveSourceDir({ ...base, isPackaged: true, readFile }), /source\.json.*install-app.*VP_SOURCE/s);
});

test('packaged with bad JSON or no string sourceDir throws', () => {
  for (const text of ['nope', '{}', '{"sourceDir":3}', '{"sourceDir":""}', '{"sourceDir":"rel"}']) {
    assert.throws(() => resolveSourceDir({ ...base, isPackaged: true, readFile: read(text) }), /source\.json/, text);
  }
});
