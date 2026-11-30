import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { descendants, stopServer, isStopping } from '../lib/stop.js';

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
  const terms = [];
  const grandchildPid = await new Promise((resolve, reject) => {
    let buf = '';
    let seen = 0;
    exited.then(() => reject(new Error('fixture exited before printing the grandchild pid')));
    child.stdout.on('data', (d) => {
      buf += d;
      const m = /grandchild (\d+)/.exec(buf);
      if (m) resolve(Number(m[1]));
      const n = (buf.match(/term \d+/g) || []).length;
      for (; seen < n; seen++) terms.push(Date.now());
    });
  });
  const h = { child, exited, grandchildPid, terms };
  handles.push(h);
  grandchildren.push(grandchildPid);
  return h;
}

async function gone(pid, ms = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !alive(pid);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

after(() => {
  for (const h of handles) { try { process.kill(-h.child.pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const pid of grandchildren) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
});

test('a server that exits on SIGTERM stops clean', async () => {
  const h = await fixture('0');
  assert.equal(await stopServer(h, { graceMs: 2000, secondMs: 300 }), 'clean');
  // The server left its detached grandchild behind; stopServer reaps it.
  assert.ok(await gone(h.grandchildPid), 'detached grandchild survived a clean stop');
});

test('a server that ignores SIGTERM is killed with its detached grandchild', async () => {
  const h = await fixture('stubborn');
  assert.ok(alive(h.grandchildPid));
  assert.equal(await stopServer(h, { graceMs: 300, secondMs: 300 }), 'killed');
  assert.ok(await gone(h.grandchildPid), 'detached grandchild survived');
  assert.throws(() => process.kill(h.child.pid, 0), { code: 'ESRCH' });
});

test('a server that exits on the second SIGTERM reports second-signal', async () => {
  const h = await fixture('second');
  assert.equal(await stopServer(h, { graceMs: 300, secondMs: 2000 }), 'second-signal');
  assert.ok(await gone(h.grandchildPid), 'detached grandchild survived');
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

test('concurrent stopServer calls share one sequence: one SIGTERM per window', async () => {
  const h = await fixture('second');
  const a = stopServer(h, { graceMs: 800, secondMs: 2000 });
  const b = stopServer(h, { graceMs: 800, secondMs: 2000 });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(h.terms.length, 1, 'a concurrent call must not send a second SIGTERM early');
  assert.deepEqual(await Promise.all([a, b]), ['second-signal', 'second-signal']);
  assert.equal(h.terms.length, 2);
});

test('a failing pgrep still kills the server and reports a partial sweep', async () => {
  const h = await fixture('stubborn');
  const warnings = [];
  const pgrep = async () => { throw new Error('pgrep: spawn ENOENT'); };
  const r = await stopServer(h, { graceMs: 200, secondMs: 200, pgrep, onWarning: (m) => warnings.push(m) });
  assert.equal(r, 'killed');
  assert.ok(warnings.length > 0 && /pgrep/.test(warnings.join()));
  assert.ok(!alive(h.child.pid));
  process.kill(-h.grandchildPid, 'SIGKILL'); // the sweep could not see it
});

test('isStopping is true only while a stop is in flight', async () => {
  const h = await fixture('0');
  assert.equal(isStopping(h), false);
  const p = stopServer(h, { graceMs: 2000, secondMs: 300 });
  assert.equal(isStopping(h), true);
  await p;
  assert.equal(isStopping(h), false);
});
