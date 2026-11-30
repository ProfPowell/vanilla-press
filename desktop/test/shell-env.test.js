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
