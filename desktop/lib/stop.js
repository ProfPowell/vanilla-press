import { execFile } from 'node:child_process';

// Direct children of pid; pgrep exits 1 when there are none.
function runPgrep(pid) {
  return new Promise((resolve) => {
    execFile('pgrep', ['-P', String(pid)], (err, stdout) => {
      resolve(String(stdout || '').split('\n').map((s) => Number(s.trim())).filter(Boolean));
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

// SIGKILL a process's group; fall back to the plain pid when the group kill
// is not possible. A process that is already gone is fine.
function killGroup(kill, pid) {
  try { kill(-pid, 'SIGKILL'); return; } catch (e) {
    if (e?.code !== 'ESRCH' && e?.code !== 'EPERM') return;
  }
  try { kill(pid, 'SIGKILL'); } catch { /* gone */ }
}

export async function stopServer(handle, { graceMs = 15000, secondMs = 3000, kill = process.kill } = {}) {
  const { child, exited } = handle;
  const pid = child.pid;
  if (hasExited(child)) return 'clean';

  const term = () => {
    try { kill(pid, 'SIGTERM'); return true; } catch (e) { return e?.code !== 'ESRCH'; }
  };
  if (!term()) return 'clean';
  if (await waitFor(exited, graceMs)) return 'clean';

  // `vp app` exits at once on a second signal and kills its previews.
  term();
  if (await waitFor(exited, secondMs)) return 'second-signal';

  // Last resort. Collect descendants BEFORE killing: once the parent dies its
  // children are reparented and pgrep -P can no longer find them.
  const kids = await descendants(pid);
  killGroup(kill, pid);
  for (const d of kids) killGroup(kill, d);
  await waitFor(exited, 1000);
  return 'killed';
}
