import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

const START = '__VP_ENV_START__';
const END = '__VP_ENV_END__';

export function parseEnvOutput(stdout) {
  const s = String(stdout);
  const a = s.indexOf(START);
  const b = a === -1 ? -1 : s.indexOf(END, a + START.length);
  if (a === -1 || b === -1) throw new Error('login shell printed no environment');
  const env = {};
  for (const entry of s.slice(a + START.length, b).split('\0')) {
    const i = entry.indexOf('=');
    if (i > 0) env[entry.slice(0, i)] = entry.slice(i + 1);
  }
  return env;
}

const MAX_BUFFER = 16 * 1024 * 1024;

// Like execFile, but stdin is closed (a prompting rc file gets EOF, not a hang)
// and stdout is handed back even when the exit code is non-zero.
function runShell(file, args, opts, cb) {
  const child = spawn(file, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  let size = 0;
  let overflow = false;
  child.stdout.on('data', (d) => {
    size += d.length;
    if (size > MAX_BUFFER) {
      overflow = true;
      child.kill('SIGKILL');
      return;
    }
    chunks.push(d);
  });
  child.stderr.resume();
  let called = false;
  const done = (err) => {
    if (called) return;
    called = true;
    cb(err, Buffer.concat(chunks).toString('utf8'));
  };
  child.on('error', done);
  child.on('close', (code, signal) => {
    if (overflow) return done(new Error('login shell output exceeded the buffer limit'));
    done(code === 0 ? null : new Error(`login shell exited with ${signal || `code ${code}`}`));
  });
  return child;
}

// SIGTERM now, SIGKILL after graceMs if the child is still alive.
function killHard(child, graceMs = 1000) {
  try { child.kill('SIGTERM'); } catch { return; }
  const t = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }, graceMs);
  t.unref?.();
  child.once?.('close', () => clearTimeout(t));
}

export function readLoginShellEnv({ shell = process.env.SHELL || '/bin/zsh', run = runShell, timeoutMs = 10000, killGraceMs = 1000 } = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    let child;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(v);
    };
    const timer = setTimeout(() => {
      if (child) killHard(child, killGraceMs);
      finish(reject, new Error(`login shell timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    try {
      child = run(
        shell,
        ['-ilc', "printf '__VP_ENV_START__'; env -0; printf '__VP_ENV_END__'"],
        {},
        (err, stdout) => {
          // Valid markers win over the exit code: a noisy rc file may exit non-zero.
          try { return finish(resolve, parseEnvOutput(stdout)); } catch (e) {
            finish(reject, err || e);
          }
        },
      );
    } catch (e) {
      finish(reject, e);
    }
  });
}

function findOnPath(PATH) {
  for (const dir of String(PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, 'node');
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* keep looking */ }
  }
  return null;
}

export function findNode(env) {
  const notFound = () => new Error("node was not found on your login shell's PATH");
  const nodePath = findOnPath(env?.PATH);
  if (!nodePath) return Promise.reject(notFound());
  return new Promise((resolve, reject) => {
    const child = execFile(nodePath, ['--version'], { env: { ...env }, timeout: 10000, killSignal: 'SIGKILL' }, (err, stdout) => {
      const version = String(stdout || '').trim();
      if (err || !version.startsWith('v')) return reject(notFound());
      resolve({ path: nodePath, version });
    });
    child.stdin?.end();
  });
}

const triple = (v) => {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
};

export function satisfiesEngines(version, range) {
  const m = /^>=\s*(\d+\.\d+\.\d+)$/.exec(String(range).trim());
  if (!m) return { ok: true, warning: `engines.node "${range}" is not a >=X.Y.Z range; not checked` };
  const have = triple(version);
  if (!have) return { ok: true, warning: `could not read node version "${version}"; not checked` };
  const need = triple(m[1]);
  for (let i = 0; i < 3; i++) {
    if (have[i] !== need[i]) return { ok: have[i] > need[i] };
  }
  return { ok: true };
}
