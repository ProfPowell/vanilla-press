import { spawn } from 'node:child_process';
import { openLog } from './log.js';

async function healthApp(base, fetchFn) {
  const res = await fetchFn(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) return 'other';
  try {
    const body = await res.json();
    return body?.app === 'vanilla-press' ? 'vanilla-press' : 'other';
  } catch {
    return 'other';
  }
}

export async function probePort(port, { fetch: fetchFn = globalThis.fetch, host = '127.0.0.1' } = {}) {
  try {
    return await healthApp(`http://${host}:${port}`, fetchFn);
  } catch (e) {
    // A timeout means something is listening but not answering; any other
    // failure to connect (refused, unreachable) means the port is free.
    return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'other' : 'free';
  }
}

export function startServer({ sourceDir, port = 3017, logPath, entry = 'bin/vp.js', nodePath = 'node', env = process.env }) {
  const log = openLog(logPath);
  const child = spawn(nodePath, [entry, 'app', '--port', String(port)], {
    cwd: sourceDir,
    env: { ...env, VP_NO_OPEN: '1' },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let resolveUrl, rejectUrl;
  const url = new Promise((res, rej) => { resolveUrl = res; rejectUrl = rej; });
  url.catch(() => {}); // a caller that awaits only `exited` must not trip unhandled-rejection

  const exited = new Promise((resolve) => {
    let settled = false;
    const settle = (code, signal, reason) => {
      if (settled) return;
      settled = true;
      rejectUrl(new Error(reason || `Vanilla Press exited before it was ready (${signal || `code ${code}`})`));
      resolve({ code, signal });
    };
    child.on('error', (err) => {
      log.stream.write(`[desktop] could not start: ${err.message}\n`);
      settle(null, null, `could not start Vanilla Press: ${err.message}`);
    });
    // Settle on 'exit': 'close' waits for every holder of the pipes, and a
    // grandchild that inherited them can delay it indefinitely. Give the pipes
    // a short capped moment to flush so the last lines reach the log first.
    child.on('exit', (code, signal) => {
      const t = setTimeout(() => settle(code, signal), 200);
      child.once('close', () => { clearTimeout(t); settle(code, signal); });
    });
    child.on('close', (code, signal) => {
      log.stream.end(`[desktop] exited (${signal || `code ${code}`})\n`);
    });
  });

  let buf = '';
  let found = false;
  child.stdout.on('data', (d) => {
    log.stream.write(d);
    if (found) return;
    buf += d.toString('utf8');
    const m = /Vanilla Press is running at (\S+)/.exec(buf);
    if (m) { found = true; buf = ''; resolveUrl(m[1]); }
  });
  child.stderr.on('data', (d) => log.stream.write(d));

  return { child, url, exited };
}

export function waitReady(url, { timeoutMs = 30000, intervalMs = 200, fetch: fetchFn = globalThis.fetch, exited } = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      fn(v);
    };
    const deadline = setTimeout(
      () => finish(reject, new Error(`Vanilla Press did not become ready within ${timeoutMs} ms`)),
      timeoutMs,
    );
    exited?.then(
      (r) => finish(reject, new Error(`Vanilla Press exited before it was ready (${r.signal || `code ${r.code}`})`)),
      () => {},
    );
    const poll = async () => {
      if (done) return;
      try {
        if ((await healthApp(url, fetchFn)) === 'vanilla-press') return finish(resolve);
      } catch { /* not up yet */ }
      if (!done) timer = setTimeout(poll, intervalMs);
    };
    poll();
  });
}
