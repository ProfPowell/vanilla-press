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
