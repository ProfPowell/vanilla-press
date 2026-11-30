import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { openLog, tailLines } from '../lib/log.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'vp-log-'));
const write = async (log, text) => { log.stream.end(text); await once(log.stream, 'close'); };

test('a file of 6 MB rotates to .1 and the new file holds only new writes', async () => {
  const p = join(tmp(), 'vp.log');
  writeFileSync(p, 'x'.repeat(6 * 1024 * 1024));
  const log = openLog(p);
  await write(log, 'fresh\n');
  assert.equal(readFileSync(p, 'utf8'), 'fresh\n');
  assert.equal(statSync(p + '.1').size, 6 * 1024 * 1024);
});

test('a small file is appended to, not truncated', async () => {
  const p = join(tmp(), 'vp.log');
  writeFileSync(p, 'old\n');
  const log = openLog(p);
  await write(log, 'new\n');
  assert.equal(readFileSync(p, 'utf8'), 'old\nnew\n');
  assert.equal(existsSync(p + '.1'), false);
});

test('a missing folder is created', async () => {
  const p = join(tmp(), 'a', 'b', 'vp.log');
  const log = openLog(p);
  assert.equal(log.path, p);
  await write(log, 'hi\n');
  assert.equal(readFileSync(p, 'utf8'), 'hi\n');
});

test('tailLines returns the last 40 of 100 lines', () => {
  const p = join(tmp(), 'vp.log');
  writeFileSync(p, Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  const lines = tailLines(p).split('\n');
  assert.equal(lines.length, 40);
  assert.equal(lines[0], 'line 61');
  assert.equal(lines[39], 'line 100');
});

test('tailLines of a missing file is empty', () => {
  assert.equal(tailLines(join(tmp(), 'nope.log')), '');
});

test('a failing write does not raise an uncaught exception', async () => {
  const p = join(tmp(), 'vp.log');
  const log = openLog(p);
  log.stream.destroy(new Error('ENOSPC (simulated)'));
  log.stream.write('after failure\n');
  await new Promise((r) => setTimeout(r, 50));
});
