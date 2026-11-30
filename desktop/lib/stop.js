import { execFile } from 'node:child_process';

// Direct children of pid. pgrep exits 1 when there are none; any other
// failure (missing binary, other codes) rejects so it cannot pass for "none".
function runPgrep(pid) {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/pgrep', ['-P', String(pid)], (err, stdout) => {
      if (err && err.code !== 1) return reject(err);
      resolve(String(stdout || '').split('\n').map((x) => Number(x.trim())).filter(Boolean));
    });
  });
}

// Every descendant of pid, breadth-first, so grandchildren are included.
export async function descendants(pid, { pgrep = runPgrep } = {}) {
  const seen = new Set([pid]);
  const out = [];
  let level = [pid];
  while (level.length) {
    const next = [];
    for (const p of level) {
      for (const c of await pgrep(p)) {
        if (seen.has(c)) continue;
        seen.add(c);
        out.push(c);
        next.push(c);
      }
    }
    level = next;
  }
  return out;
}

const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

function waitFor(exited, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    exited.then(() => { clearTimeout(t); resolve(true); }, () => { clearTimeout(t); resolve(true); });
  });
}

// Signal a process's group; fall back to the plain pid when the group
// signal is not possible. A process that is already gone is fine.
function signalGroup(kill, pid, signal) {
  try { kill(-pid, signal); return; } catch (e) {
    if (e?.code !== 'ESRCH' && e?.code !== 'EPERM') return;
  }
  try { kill(pid, signal); } catch { /* gone */ }
}

const isAlive = (kill, pid) => { try { kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const inFlight = new WeakMap();

// True while a stopServer sequence is running for this handle.
export const isStopping = (handle) => inFlight.has(handle);

// Concurrent calls on one handle share one sequence: a second SIGTERM inside
// the grace window would make `vp app` skip its graceful shutdown.
export function stopServer(handle, opts = {}) {
  if (inFlight.has(handle)) return inFlight.get(handle);
  const p = runStop(handle, opts).finally(() => inFlight.delete(handle));
  inFlight.set(handle, p);
  return p;
}

async function runStop(handle, {
  graceMs = 15000, secondMs = 3000, reapMs = 3000, kill = process.kill, pgrep, onWarning = () => {},
} = {}) {
  const { child, exited } = handle;
  const pid = child.pid;
  if (hasExited(child)) return 'clean';

  let partial = false;
  const snapshot = new Set();
  const refresh = async () => {
    try { for (const d of await descendants(pid, { pgrep })) snapshot.add(d); } catch (e) {
      partial = true;
      onWarning(`descendant sweep incomplete (pgrep): ${e.message}`);
    }
  };

  const term = () => {
    try { kill(pid, 'SIGTERM'); return true; } catch (e) { return e?.code !== 'ESRCH'; }
  };

  // Anything the server left running after it exits, on any path, is stopped:
  // SIGTERM to its group, SIGKILL after reapMs.
  const reap = async () => {
    const left = [...snapshot].filter((d) => isAlive(kill, d));
    for (const d of left) signalGroup(kill, d, 'SIGTERM');
    const end = Date.now() + reapMs;
    let rest = left;
    while (rest.length && Date.now() < end) {
      await sleep(50);
      rest = rest.filter((d) => isAlive(kill, d));
    }
    for (const d of rest) signalGroup(kill, d, 'SIGKILL');
  };

  await refresh();
  if (!term()) { await reap(); return 'clean'; }
  if (await waitFor(exited, graceMs)) { await reap(); return 'clean'; }

  // `vp app` exits at once on a second signal and kills its previews.
  await refresh();
  term();
  if (await waitFor(exited, secondMs)) { await reap(); return 'second-signal'; }

  // Last resort. Descendants are collected BEFORE killing: once the parent dies
  // its children are reparented and pgrep -P can no longer find them.
  await refresh();
  signalGroup(kill, pid, 'SIGKILL');
  for (const d of snapshot) signalGroup(kill, d, 'SIGKILL');
  await waitFor(exited, 1000);
  if (partial) onWarning('server killed, but its descendants may not all have been found');
  return 'killed';
}
