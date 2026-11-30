import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probePort, startServer, waitReady } from '../lib/server.js';

const here = dirname(fileURLToPath(import.meta.url));
const entry = join(here, 'fixtures', 'fake-vp.mjs');
const handles = [];
const servers = [];
const grandchildren = [];

function start(extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vp-srv-'));
  const logPath = join(dir, 'vp.log');
  const h = startServer({
    sourceDir: dir, port: 0, entry, nodePath: process.execPath, logPath,
    env: { ...process.env, ...extraEnv },
  });
  h.logPath = logPath;
  handles.push(h);
  return h;
}

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, '127.0.0.1', () => { servers.push(s); resolve(s); });
  });
}

after(async () => {
  for (const h of handles) {
    try { process.kill(-h.child.pid, 'SIGKILL'); } catch { /* gone */ }
  }
  for (const pid of grandchildren) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const s of servers) s.close();
});

test('probePort: an unused port is free', async () => {
  const s = await listen(() => {});
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  assert.equal(await probePort(port), 'free');
});

test('probePort: the fixture is vanilla-press', async () => {
  const h = start();
  const url = await h.url;
  assert.equal(await probePort(new URL(url).port), 'vanilla-press');
});

test('probePort: a 404 server is other', async () => {
  const s = await listen((req, res) => { res.statusCode = 404; res.end('nope'); });
  assert.equal(await probePort(s.address().port), 'other');
});

test('probePort: a non-JSON 200 is other', async () => {
  const s = await listen((req, res) => res.end('<html>'));
  assert.equal(await probePort(s.address().port), 'other');
});

test('start: url resolves and waitReady resolves', async () => {
  const h = start();
  const url = await h.url;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  await waitReady(url, { exited: h.exited });
});

test('start: the child gets VP_NO_OPEN=1', async () => {
  const h = start({ VP_NO_OPEN: '0' });
  const url = await h.url;
  const body = await (await fetch(url + '/env')).json();
  assert.equal(body.VP_NO_OPEN, '1');
});

test('start: an immediate exit rejects url within 2 s and logs the error', async () => {
  const t0 = Date.now();
  const h = start({ FAKE_EXIT: '1' });
  await assert.rejects(h.url);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  const r = await h.exited;
  assert.equal(r.code, 1);
  // the log stream may flush just after exit
  await new Promise((r2) => setTimeout(r2, 100));
  assert.match(readFileSync(h.logPath, 'utf8'), /SyntaxError: boom/);
});

test('start: awaiting only exited raises no unhandled rejection', async () => {
  let unhandled = null;
  const on = (e) => { unhandled = e; };
  process.on('unhandledRejection', on);
  const h = start({ FAKE_EXIT: '1' });
  await h.exited;
  await new Promise((r) => setTimeout(r, 50));
  process.off('unhandledRejection', on);
  assert.equal(unhandled, null);
});

test('waitReady rejects on timeout when health is not vanilla-press', async () => {
  const h = start({ FAKE_HEALTH: 'other' });
  const url = await h.url;
  await assert.rejects(waitReady(url, { timeoutMs: 500, intervalMs: 50, exited: h.exited }));
});

test('waitReady rejects at once when the process exits', async () => {
  const h = start();
  const url = await h.url;
  const p = waitReady(url + '0', { timeoutMs: 10000, intervalMs: 50, exited: h.exited });
  process.kill(-h.child.pid, 'SIGKILL');
  const t0 = Date.now();
  await assert.rejects(p);
  assert.ok(Date.now() - t0 < 2000);
});

test('an external SIGKILL settles exited with signal SIGKILL', async () => {
  const h = start();
  await h.url;
  process.kill(-h.child.pid, 'SIGKILL');
  const r = await h.exited;
  assert.equal(r.signal, 'SIGKILL');
});

test('exited settles promptly even when a grandchild holds the pipes', async () => {
  const pidfile = join(mkdtempSync(join(tmpdir(), 'vp-gc-')), 'pid');
  const t0 = Date.now();
  const h = start({ FAKE_GRANDCHILD: pidfile });
  const r = await h.exited;
  const took = Date.now() - t0;
  if (existsSync(pidfile)) grandchildren.push(Number(readFileSync(pidfile, 'utf8')));
  assert.equal(r.code, 0);
  assert.ok(took < 1000, `exited took ${took} ms`);
});

test('startServer without env still passes the parent environment (PATH)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vp-srv-'));
  const h = startServer({ sourceDir: dir, port: 0, entry, nodePath: process.execPath, logPath: join(dir, 'l.log') });
  handles.push(h);
  await h.url;
});

test('a spawn error rejects url with the error message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vp-srv-'));
  const h = startServer({ sourceDir: dir, port: 0, entry, nodePath: '/nonexistent/node', logPath: join(dir, 'l.log'), env: process.env });
  await assert.rejects(h.url, /ENOENT/);
  await h.exited;
});
