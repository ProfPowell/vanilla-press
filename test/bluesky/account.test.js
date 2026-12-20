import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archivedBlueskyDid, openBlueskyClient, blueskyEditsEnabled, blueskyMessage } from '../../src/bluesky/account.js';
import { updateService } from '../../src/services/store.js';
import { BlueskyError } from '../../src/bluesky/client.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';

const DID = 'did:plc:standinaccount0000000000';

describe('bluesky account', () => {
  let root, env, siteDir, standin;
  const social = (accounts) => {
    mkdirSync(join(siteDir, 'config'), { recursive: true });
    writeFileSync(join(siteDir, 'config', 'social.json'), JSON.stringify({ accounts }));
  };
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-bsky-account-'));
    siteDir = join(root, 'site');
    env = { VP_CONFIG_DIR: join(root, 'config') };
    standin = await startBlueskyStandin({ handle: 'me.test', did: DID, password: 'pw-1234' });
  });
  afterEach(async () => {
    await standin.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('archivedBlueskyDid reads the archived bluesky account', () => {
    assert.equal(archivedBlueskyDid(siteDir), null);
    social([{ service: 'mastodon', did: 'x', archive: true }, { service: 'bluesky', did: 'did:plc:a' }]);
    assert.equal(archivedBlueskyDid(siteDir), null);
    social([{ service: 'bluesky', did: DID, archive: true }]);
    assert.equal(archivedBlueskyDid(siteDir), DID);
  });

  it('opens a client for the archived account, with or without @', async () => {
    social([{ service: 'bluesky', handle: 'me.test', did: DID, archive: true }]);
    updateService('bluesky', { key: ' @me.test \npw-1234' }, env);
    const client = await openBlueskyClient({ env, siteDir, fetch: standin.fetch });
    assert.equal(client.did, DID);
  });

  it('refuses a different account', async () => {
    social([{ service: 'bluesky', did: 'did:plc:other', archive: true }]);
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    await assert.rejects(openBlueskyClient({ env, siteDir, fetch: standin.fetch }), (e) =>
      e instanceof BlueskyError && e.code === 'Other' &&
      e.message === 'This app password is for me.test, but your site archives a different Bluesky account.');
  });

  it('asks to mark an account when none is archived', async () => {
    social([{ service: 'bluesky', did: DID }]);
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    await assert.rejects(openBlueskyClient({ env, siteDir, fetch: standin.fetch }),
      { message: 'Mark your Bluesky account to archive in Social settings first.' });
  });

  it('asks to save the account ID when the archived account has none', async () => {
    social([{ service: 'bluesky', archive: true }]);
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    await assert.rejects(openBlueskyClient({ env, siteDir, fetch: standin.fetch }),
      { message: "Save your Bluesky account's ID in Social settings first." });
  });

  it('maps errors to plain words', () => {
    assert.equal(blueskyMessage(new BlueskyError('AuthFailed', 'x')), "Bluesky didn't accept that app password.");
    assert.equal(blueskyMessage(new BlueskyError('Network', 'x')), "Couldn't reach Bluesky. Check your connection and try again.");
    assert.equal(blueskyMessage(new BlueskyError('Other', 'odd')), 'odd');
  });

  it('edits are off unless the machine setting is true', () => {
    assert.equal(blueskyEditsEnabled(env), false);
    updateService('bluesky', { key: 'a\nb' }, env);
    assert.equal(blueskyEditsEnabled(env), false);
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'services.json'), JSON.stringify({ bluesky: { key: 'a\nb', edits: true } }));
    assert.equal(blueskyEditsEnabled(env), true);
  });
});
