import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPlist, isEnabled, enable, disable, appBundlePath, LABEL } from '../lib/login-agent.js';

const tmp = () => join(mkdtempSync(join(tmpdir(), 'vp-agent-')), 'LaunchAgents');

test('the plist opens the app hidden at load, with the path escaped', () => {
  const xml = agentPlist('/Users/me/Applications/Vanilla & <Press>.app');
  assert.equal(LABEL, 'com.vanillapress.desktop');
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<key>Label<\/key>\s*<string>com\.vanillapress\.desktop<\/string>/);
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  const args = [...xml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)[1]
    .matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(args, ['/usr/bin/open', '-a', '/Users/me/Applications/Vanilla &amp; &lt;Press&gt;.app', '--args', '--hidden']);
  assert.doesNotMatch(xml, /Vanilla & /);
});

test('enable, isEnabled, disable round-trip; disabling twice is safe', () => {
  const dir = tmp();
  assert.equal(isEnabled({ dir }), false);
  enable('/Applications/Vanilla Press.app', { dir });
  assert.equal(isEnabled({ dir }), true);
  const file = join(dir, 'com.vanillapress.desktop.plist');
  assert.equal(readFileSync(file, 'utf8'), agentPlist('/Applications/Vanilla Press.app'));
  disable({ dir });
  assert.equal(isEnabled({ dir }), false);
  assert.equal(existsSync(file), false);
  disable({ dir });
  assert.equal(isEnabled({ dir }), false);
});

test('appBundlePath finds the .app that holds the executable', () => {
  assert.equal(appBundlePath('/Users/me/Applications/Vanilla Press.app/Contents/MacOS/Vanilla Press'),
    '/Users/me/Applications/Vanilla Press.app');
  assert.equal(appBundlePath('/usr/local/bin/electron'), null);
});
