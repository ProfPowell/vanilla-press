import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { addSite } from '../../src/app/registry.js';
import { startBlueskyStandin } from '../fixtures/bluesky-standin.js';

const DID = 'did:plc:standinaccount0000000000';
const PASSWORD = 'secret-app-pass';

describe('bluesky service routes', () => {
  let root, env, app, standin, siteDir;
  const setKey = (key) => fetch(`${app.url}/api/services/bluesky`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }),
  });
  const check = async () => (await fetch(`${app.url}/api/services/bluesky/check`, { method: 'POST' })).json();
  const social = (accounts) => writeFileSync(join(siteDir, 'config', 'social.json'), JSON.stringify({ accounts }));

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-bsky-routes-'));
    env = { VP_CONFIG_DIR: join(root, 'config') };
    siteDir = join(root, 'site');
    mkdirSync(join(siteDir, 'config'), { recursive: true });
    writeFileSync(join(siteDir, 'package.json'), JSON.stringify({ dependencies: { 'cook-ssg': '*' } }));
    addSite({ path: siteDir, name: 'Site' }, { env });
    standin = await startBlueskyStandin({ handle: 'me.test', did: DID, password: PASSWORD });
    app = await startApp({ port: 0, env, fetch: standin.fetch });
  });
  after(async () => {
    await app.close();
    await standin.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('lists Bluesky under Social posting with two key parts', async () => {
    const data = await (await fetch(`${app.url}/api/services`)).json();
    const group = data.groups.find((g) => g.id === 'social');
    assert.equal(group.label, 'Social posting');
    const bsky = group.services.find((s) => s.id === 'bluesky');
    assert.deepEqual(bsky.keyParts, ['Handle', 'App password']);
  });

  it('check signs in and shows the handle', async () => {
    social([{ service: 'bluesky', handle: 'me.test', did: DID, archive: true }]);
    await setKey(`@me.test\n${PASSWORD}`);
    const text = await (await fetch(`${app.url}/api/services/bluesky/check`, { method: 'POST' })).text();
    assert.equal(text.includes(PASSWORD), false);
    assert.deepEqual(JSON.parse(text), { ok: true, handle: 'me.test', sites: [{ name: 'Site', matches: true }] });
  });

  it('check compares every site that archives Bluesky, and normalises the handle', async () => {
    const other = join(root, 'other');
    mkdirSync(join(other, 'config'), { recursive: true });
    writeFileSync(join(other, 'package.json'), JSON.stringify({ dependencies: { 'cook-ssg': '*' } }));
    writeFileSync(join(other, 'config', 'social.json'), JSON.stringify({ accounts: [{ service: 'bluesky', did: 'did:plc:zzz', archive: true }] }));
    addSite({ path: other, name: 'Other' }, { env });
    social([{ service: 'bluesky', did: DID, archive: true }]);
    await setKey(`\u200E@Me.Test.\n${PASSWORD}`);
    const answer = await check();
    assert.equal(answer.ok, true);
    assert.deepEqual(answer.sites.map((x) => [x.name, x.matches]), [['Site', true], ['Other', false]]);
    assert.equal(answer.sites[1].note, 'Other archives a different Bluesky account.');
  });

  it('check refuses an account the site does not archive', async () => {
    social([{ service: 'bluesky', handle: 'other.test', did: 'did:plc:other', archive: true }]);
    await setKey(`me.test\n${PASSWORD}`);
    const answer = await check();
    assert.equal(answer.ok, true);
    assert.equal(answer.sites[0].matches, false);
    assert.equal(answer.sites[0].note, 'Site archives a different Bluesky account.');
  });

  it('check says so when no site archives a Bluesky account', async () => {
    social([{ service: 'bluesky', did: DID }]);
    const other = join(root, 'other');
    writeFileSync(join(other, 'config', 'social.json'), '{}');
    await setKey(`me.test\n${PASSWORD}`);
    assert.equal((await check()).error, 'Mark your Bluesky account to archive in Social settings first.');
  });

  it('check reports a wrong app password', async () => {
    social([{ service: 'bluesky', did: DID, archive: true }]);
    await setKey('me.test\nnot-the-password');
    const text = await (await fetch(`${app.url}/api/services/bluesky/check`, { method: 'POST' })).text();
    assert.equal(JSON.parse(text).error, "Bluesky didn't accept that app password.");
    assert.equal(text.includes('not-the-password'), false);
  });

  it('the services state never includes the app password', async () => {
    await setKey(`me.test\n${PASSWORD}`);
    const text = await (await fetch(`${app.url}/api/services`)).text();
    assert.equal(text.includes(PASSWORD), false);
    assert.equal(JSON.parse(text).groups.find((g) => g.id === 'social').services[0].hasKey, true);
  });
});
