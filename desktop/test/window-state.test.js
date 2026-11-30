import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWindowState, saveWindowState } from '../lib/window-state.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vp-win-'));

test('a round trip keeps the values', () => {
  const env = { VP_CONFIG_DIR: join(tmp(), 'nested') };
  saveWindowState({ width: 1000, height: 700, x: 40, y: 60 }, env);
  assert.ok(existsSync(join(env.VP_CONFIG_DIR, 'desktop-window.json')));
  assert.deepEqual(loadWindowState(env), { width: 1000, height: 700, x: 40, y: 60 });
});

test('a missing file gives the default', () => {
  assert.deepEqual(loadWindowState({ VP_CONFIG_DIR: tmp() }), { width: 1280, height: 860 });
});

test('a corrupt file gives the default', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'desktop-window.json'), '{ not json');
  assert.deepEqual(loadWindowState({ VP_CONFIG_DIR: dir }), { width: 1280, height: 860 });
});

test('a file with bad sizes gives the default', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'desktop-window.json'), JSON.stringify({ width: 'wide', height: -3 }));
  assert.deepEqual(loadWindowState({ VP_CONFIG_DIR: dir }), { width: 1280, height: 860 });
});
