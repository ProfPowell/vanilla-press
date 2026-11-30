import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

describe('GET /api/health', () => {
  let root, app;
  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-health-'));
    app = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config') } });
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('identifies Vanilla Press and its version', async () => {
    const res = await fetch(`${app.url}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await res.json(), { app: 'vanilla-press', version });
  });

  it('answers with no sites registered', async () => {
    const sites = await (await fetch(`${app.url}/api/sites`)).json();
    assert.deepEqual(sites, []);
    assert.equal((await fetch(`${app.url}/api/health`)).status, 200);
  });
});
