import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { descendants, stopServer } from '../lib/stop.js';

const here = dirname(fileURLToPath(import.meta.url));
const stubborn = join(here, 'fixtures', 'stubborn.mjs');
const handles = [];
const grandchildren = [];

// Builds a handle with the same shape startServer returns.
async function fixture(mode) {
  const child = spawn(process.execPath, [stubborn], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, STUBBORN: mode },
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  const grandchildPid = await new Promise((resolve) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = /grandchild (\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
  });
  const h = { child, exited, grandchildPid };
  handles.push(h);
  grandchildren.push(grandchildPid);
  return h;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

after(() => {
  for (const h of handles) { try { process.kill(-h.child.pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const pid of grandchildren) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
});

test('a server that exits on SIGTERM stops clean', async () => {
  const h = await fixture('0');
  assert.equal(await stopServer(h, { graceMs: 2000, secondMs: 300 }), 'clean');
  // The fixture's grandchild is not its to clean up; the test does it.
  process.kill(-h.grandchildPid, 'SIGKILL');
});

test('a server that ignores SIGTERM is killed with its detached grandchild', async () => {
  const h = await fixture('stubborn');
  assert.ok(alive(h.grandchildPid));
  assert.equal(await stopServer(h, { graceMs: 300, secondMs: 300 }), 'killed');
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(h.grandchildPid, 0), { code: 'ESRCH' });
  assert.throws(() => process.kill(h.child.pid, 0), { code: 'ESRCH' });
});

test('a server that exits on the second SIGTERM reports second-signal', async () => {
  const h = await fixture('second');
  assert.equal(await stopServer(h, { graceMs: 300, secondMs: 2000 }), 'second-signal');
  process.kill(-h.grandchildPid, 'SIGKILL');
});

test('descendants includes children and grandchildren', async () => {
  const h = await fixture('stubborn');
  const found = await descendants(h.child.pid);
  assert.ok(found.includes(h.grandchildPid), `${found} should include ${h.grandchildPid}`);
  assert.ok(!found.includes(h.child.pid));
  // A grandchild below the grandchild, via a stub pgrep.
  const tree = { 1: [2, 3], 2: [4], 3: [], 4: [5], 5: [] };
  assert.deepEqual(await descendants(1, { pgrep: async (p) => tree[p] || [] }), [2, 3, 4, 5]);
});

test('stopServer twice is safe; the second call is clean', async () => {
  const h = await fixture('stubborn');
  assert.equal(await stopServer(h, { graceMs: 200, secondMs: 200 }), 'killed');
  assert.equal(await stopServer(h, { graceMs: 200, secondMs: 200 }), 'clean');
});
