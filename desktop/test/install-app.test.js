import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceJson, appTarget, installApp } from '../scripts/install-app.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vp-install-'));

test('sourceJson records an absolute path', () => {
  assert.deepEqual(JSON.parse(sourceJson('/a/b')), { sourceDir: '/a/b' });
});

test('sourceJson rejects a relative path', () => {
  assert.throws(() => sourceJson('a/b'), /absolute/);
});

test('appTarget honours VP_APP_DIR', () => {
  assert.equal(appTarget({ VP_APP_DIR: '/tmp/x' }), '/tmp/x/Vanilla Press.app');
});

test('appTarget defaults to ~/Applications', () => {
  assert.match(appTarget({}), /\/Applications\/Vanilla Press\.app$/);
});

test('a failing packager leaves the existing target untouched', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target);
  writeFileSync(join(target, 'keep.txt'), 'old');
  const packager = async () => { throw new Error('boom'); };
  await assert.rejects(installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager }), /boom/);
  assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'old');
  rmSync(dir, { recursive: true, force: true });
});

test('a successful packager replaces the target and gets the right options', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target);
  writeFileSync(join(target, 'old.txt'), 'old');
  let opts;
  const packager = async (o) => {
    opts = o;
    const built = join(o.out, 'Vanilla Press-darwin-' + o.arch, 'Vanilla Press.app');
    mkdirSync(built, { recursive: true });
    writeFileSync(join(built, 'new.txt'), 'new');
    assert.equal(JSON.parse(readFileSync(o.extraResource[0], 'utf8')).sourceDir.startsWith('/'), true);
    return [join(o.out, 'Vanilla Press-darwin-' + o.arch)];
  };
  const got = await installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager });
  assert.equal(got, target);
  assert.equal(opts.name, 'Vanilla Press');
  assert.equal(opts.appBundleId, 'com.vanillapress.desktop');
  assert.equal(opts.platform, 'darwin');
  assert.ok(opts.icon.endsWith('icon.icns'));
  assert.ok(existsSync(join(target, 'new.txt')));
  assert.ok(!existsSync(join(target, 'old.txt')));
  rmSync(dir, { recursive: true, force: true });
});

import { IGNORED } from '../scripts/install-app.js';
import { renameSync } from 'node:fs';

test('ignore patterns drop dev-only paths and keep app files', () => {
  const ignored = (p) => IGNORED.some((re) => re.test(p));
  for (const p of ['/test/x.js', '/out/a/b', '/node_modules/electron/index.js', '/scripts/install-app.js', '/SMOKE.md']) assert.ok(ignored(p), p);
  for (const p of ['/main.js', '/preload.cjs', '/lib/server.js', '/pages/stopped.html', '/assets/icon.icns', '/package.json']) assert.ok(!ignored(p), p);
});

const okPackager = async (o) => {
  const built = join(o.out, 'Vanilla Press-darwin-' + o.arch, 'Vanilla Press.app');
  mkdirSync(built, { recursive: true });
  writeFileSync(join(built, 'new.txt'), 'new');
  return [join(o.out, 'Vanilla Press-darwin-' + o.arch)];
};

test('replace leaves only the new app, and clears stale .old/.new', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  for (const d of [target, target + '.old', target + '.new']) { mkdirSync(d); writeFileSync(join(d, 'old.txt'), 'x'); }
  await installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager: okPackager });
  assert.ok(existsSync(join(target, 'new.txt')));
  assert.ok(!existsSync(join(target, 'old.txt')));
  assert.ok(!existsSync(target + '.old'));
  assert.ok(!existsSync(target + '.new'));
  rmSync(dir, { recursive: true, force: true });
});

test('a failing second rename restores the old app and rethrows', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target);
  writeFileSync(join(target, 'keep.txt'), 'old');
  let n = 0;
  const rename = (a, b) => { if (++n === 2) throw new Error('rename failed'); renameSync(a, b); };
  await assert.rejects(installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager: okPackager, rename }), /rename failed/);
  assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'old');
  assert.ok(!existsSync(target + '.old'));
  rmSync(dir, { recursive: true, force: true });
});

test('a crashed earlier swap (only .old) is recovered even if packaging then fails', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target + '.old');
  writeFileSync(join(target + '.old', 'marker.txt'), 'm');
  const packager = async () => { throw new Error('boom'); };
  await assert.rejects(installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager }), /boom/);
  assert.equal(readFileSync(join(target, 'marker.txt'), 'utf8'), 'm');
  assert.ok(!existsSync(target + '.old'));
  rmSync(dir, { recursive: true, force: true });
});

test('a crashed earlier swap is recovered, then replaced by the new app', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target + '.old');
  await installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager: okPackager });
  assert.ok(existsSync(join(target, 'new.txt')));
  assert.ok(!existsSync(target + '.old'));
  rmSync(dir, { recursive: true, force: true });
});

test('if the rollback rename also fails, the original error is thrown and .old stays', async () => {
  const dir = tmp();
  const target = join(dir, 'Vanilla Press.app');
  mkdirSync(target);
  writeFileSync(join(target, 'keep.txt'), 'old');
  let n = 0;
  const rename = (a, b) => { n++; if (n === 2) throw new Error('swap failed'); if (n === 3) throw new Error('restore failed'); renameSync(a, b); };
  await assert.rejects(
    installApp({ outDir: join(dir, 'out'), env: { VP_APP_DIR: dir }, packager: okPackager, rename }),
    (e) => /swap failed/.test(e.message) && /restore failed/.test(e.cause?.message ?? ''),
  );
  assert.equal(readFileSync(join(target + '.old', 'keep.txt'), 'utf8'), 'old');
  rmSync(dir, { recursive: true, force: true });
});
