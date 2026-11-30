import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideStart } from '../lib/start-decision.js';

test('Vanilla Press already there: attach', () => {
  assert.deepEqual(decideStart('vanilla-press', 3017), { mode: 'attach' });
});

test('a free port: start', () => {
  assert.deepEqual(decideStart('free', 3017), { mode: 'start' });
});

test('something else on the port: error naming it', () => {
  assert.deepEqual(decideStart('other', 3017), { mode: 'error', message: 'Port 3017 is in use by another program.' });
  assert.deepEqual(decideStart('other', 4321), { mode: 'error', message: 'Port 4321 is in use by another program.' });
});
