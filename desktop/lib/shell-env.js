import { execFile } from 'node:child_process';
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

export function readLoginShellEnv({ shell = process.env.SHELL || '/bin/zsh', run = execFile, timeoutMs = 10000 } = {}) {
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
      try { child?.kill?.(); } catch { /* already gone */ }
      finish(reject, new Error(`login shell timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    try {
      child = run(
        shell,
        ['-ilc', "printf '__VP_ENV_START__'; env -0; printf '__VP_ENV_END__'"],
        { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
        (err, stdout) => {
          if (err) return finish(reject, err);
          try { finish(resolve, parseEnvOutput(stdout)); } catch (e) { finish(reject, e); }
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
    execFile(nodePath, ['--version'], { env: { ...env }, timeout: 10000 }, (err, stdout) => {
      const version = String(stdout || '').trim();
      if (err || !version.startsWith('v')) return reject(notFound());
      resolve({ path: nodePath, version });
    });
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
