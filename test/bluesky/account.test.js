import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archivedBlueskyDid, openBlueskyClient, blueskyEditsEnabled, blueskyMessage, blueskyAccount, TURNED_OFF,
} from '../../src/bluesky/account.js';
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
  it('a Bluesky switched off on Services is not set up', async () => {
    social([{ service: 'bluesky', handle: 'me.test', did: DID, archive: true }]);
    updateService('bluesky', { key: 'me.test\npw-1234', enabled: false }, env);
    await assert.rejects(openBlueskyClient({ env, siteDir, fetch: standin.fetch }), { message: TURNED_OFF });
    assert.equal(standin.calls.filter((c) => c.path.includes('createSession')).length, 0);
  });

  it('resolves a handle without signing in, at the app view env sets', async () => {
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    const account = blueskyAccount({ env: { ...env, VP_BLUESKY_APPVIEW_URL: standin.url }, siteDir });
    assert.equal(await account.resolveHandle('me.test'), DID);
    assert.equal(await account.resolveHandle('nobody.test'), null);
    assert.equal(standin.calls.filter((c) => c.path.includes('createSession')).length, 0);
    assert.equal(standin.calls.filter((c) => c.path.includes('resolveHandle')).length, 2);
  });

  it('keeps one signed-in client, and signs in again only when it has to', async () => {
    social([{ service: 'bluesky', handle: 'me.test', did: DID, archive: true }]);
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    let opened = 0;
    let refuseNext = false;
    const open = async () => {
      opened += 1;
      const n = opened;
      return {
        did: DID, handle: 'me.test', pds: 'x', resolveHandle: async () => DID,
        async deleteRecord() {
          if (refuseNext) { refuseNext = false; throw new BlueskyError('AuthFailed', 'The Bluesky session ended and could not be renewed.'); }
          return n;
        },
      };
    };
    const account = blueskyAccount({ env, siteDir, fetch: standin.fetch, open });
    const [a] = await Promise.all([account.openClient(), account.openClient()]);
    await account.openClient();
    assert.equal(opened, 1, 'one sign-in for calls together and after');
    assert.equal(a.did, DID);
    // a session that can't be renewed: sign in again, once, and retry
    refuseNext = true;
    assert.equal(await a.deleteRecord({}), 2);
    assert.equal(opened, 2);
    await account.openClient();
    assert.equal(opened, 2);
    // a new key saved on Services
    updateService('bluesky', { key: 'me.test\npw-5678' }, env);
    await account.openClient();
    assert.equal(opened, 3);
    // switched off: refused, with no sign-in
    updateService('bluesky', { enabled: false }, env);
    await assert.rejects(account.openClient(), { message: TURNED_OFF });
    assert.equal(opened, 3);
    // a failed sign-in is not kept
    updateService('bluesky', { enabled: true }, env);
    let fail = true;
    const flaky = blueskyAccount({ env, siteDir, fetch: standin.fetch, open: async () => { if (fail) { fail = false; throw new BlueskyError('Network', 'down'); } return open(); } });
    await assert.rejects(flaky.openClient(), { message: 'down' });
    assert.equal((await flaky.openClient()).did, DID);
  });
  it('a call refused again after a fresh sign-in is refused, with one sign-in more', async () => {
    social([{ service: 'bluesky', handle: 'me.test', did: DID, archive: true }]);
    updateService('bluesky', { key: 'me.test\npw-1234' }, env);
    for (let i = 0; i < 5; i += 1) standin.failNext('deleteRecord', { status: 401, error: 'AuthenticationRequired' });
    const account = blueskyAccount({ env, siteDir, fetch: standin.fetch });
    const client = await account.openClient();
    await assert.rejects(client.deleteRecord({ collection: 'app.bsky.feed.post', rkey: 'k1' }), (e) => e instanceof BlueskyError && e.code === 'AuthFailed');
    assert.equal(standin.calls.filter((c) => c.path.includes('createSession')).length, 2);
  });
});
