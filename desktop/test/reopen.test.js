import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowOnReopen } from '../lib/reopen.js';

test('launched hidden, 5 s in: do not show', () => {
  assert.equal(shouldShowOnReopen({ launchedHidden: true, launchedAt: 1000, now: 6000 }), false);
});
test('launched hidden, 31 s in: show', () => {
  assert.equal(shouldShowOnReopen({ launchedHidden: true, launchedAt: 1000, now: 32000 }), true);
});
test('not launched hidden: show', () => {
  assert.equal(shouldShowOnReopen({ launchedHidden: false, launchedAt: 1000, now: 2000 }), true);
});
