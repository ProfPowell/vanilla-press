import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEnvOutput, readLoginShellEnv, findNode, satisfiesEngines } from '../lib/shell-env.js';

test('parseEnvOutput ignores banner noise around the markers', () => {
  const out = 'Welcome to oh-my-zsh\n__VP_ENV_START__PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/x\0A=b=c\0__VP_ENV_END__\nnvm: done';
  assert.deepEqual(parseEnvOutput(out), { PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/x', A: 'b=c' });
});

test('parseEnvOutput throws without markers', () => {
  assert.throws(() => parseEnvOutput('nothing here'), { message: 'login shell printed no environment' });
});

test('readLoginShellEnv reads the real environment through /bin/sh', async () => {
  const env = await readLoginShellEnv({ shell: '/bin/sh' });
  assert.ok(env.PATH && env.PATH.length > 0);
});

test('readLoginShellEnv rejects on timeout', async () => {
  await assert.rejects(readLoginShellEnv({ run: () => {}, timeoutMs: 50 }), /timed out/);
});

test('satisfiesEngines', () => {
  assert.equal(satisfiesEngines('v25.4.0', '>=22.0.0').ok, true);
  assert.equal(satisfiesEngines('v20.11.1', '>=22.0.0').ok, false);
  assert.equal(satisfiesEngines('v22.0.0', '>=22.0.0').ok, true);
  const r = satisfiesEngines('v25.4.0', '^22 || ^24');
  assert.equal(r.ok, true);
  assert.ok(r.warning);
});

test('findNode finds node on the given PATH', async () => {
  const r = await findNode(process.env);
  assert.ok(r.version.startsWith('v'));
  assert.ok(r.path.startsWith('/'));
});

test('findNode rejects when node is missing', async () => {
  await assert.rejects(findNode({ PATH: '/nonexistent' }), { message: "node was not found on your login shell's PATH" });
});

// --- fake login shells: real child processes -------------------------------
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function fakeShell(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vp-shell-'));
  const file = path.join(dir, 'fakesh');
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return { file, dir };
}
const MARKED = "printf '__VP_ENV_START__'; env -0; printf '__VP_ENV_END__'";

test('readLoginShellEnv: a shell that reads stdin does not hang', async () => {
  const { file } = fakeShell(`read x\n${MARKED}`);
  const t0 = Date.now();
  const env = await readLoginShellEnv({ shell: file, timeoutMs: 5000 });
  assert.ok(env.PATH);
  assert.ok(Date.now() - t0 < 3000);
});

test('readLoginShellEnv: non-zero exit with valid markers still resolves', async () => {
  const { file } = fakeShell(`${MARKED}\nexit 3`);
  const env = await readLoginShellEnv({ shell: file, timeoutMs: 5000 });
  assert.ok(env.PATH);
});

test('readLoginShellEnv: non-zero exit without markers rejects', async () => {
  const { file } = fakeShell('echo boom >&2\nexit 3');
  await assert.rejects(readLoginShellEnv({ shell: file, timeoutMs: 5000 }));
});

test('readLoginShellEnv: a hung shell that ignores SIGTERM is killed', async () => {
  const pidFile = path.join(mkdtempSync(path.join(tmpdir(), 'vp-pid-')), 'pid');
  const { file } = fakeShell(`trap '' TERM\necho $$ > "${pidFile}"\nwhile :; do sleep 1; done`);
  await assert.rejects(readLoginShellEnv({ shell: file, timeoutMs: 300 }), /timed out/);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 1500));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
