import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp } from '../../src/app/server.js';
import { parseCsv } from '../../src/catalogs/csv.js';

const fakeGit = {
  cloneRepo: async () => {},
  changedFiles: async () => [],
  pullFastForward: async () => ({}),
  gitStatus: async () => ({ isRepo: false }),
};

describe('collection CSV routes', () => {
  let root, app, id;

  async function api(path, { method = 'GET', body } = {}) {
    const opts = { method };
    if (body !== undefined) {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${app.url}/api/sites/${id}${path}`, opts);
    return { status: res.status, data: await res.json() };
  }
  const makeCatalog = async (title) => (await api('/catalogs', { method: 'POST', body: { title, template: 'us-coins' } })).data;
  const listOf = (cat, label) => cat.design.lists.find((l) => l.label === label);
  const fieldOf = (cat, label) => cat.design.fields.find((f) => f.label === label);

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'vp-catalog-csv-'));
    const site = join(root, 'site');
    mkdirSync(join(site, 'src'), { recursive: true });
    writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'site', devDependencies: { 'cook-ssg': '^2.4.0' } }));
    app = await startApp({ port: 0, env: { VP_CONFIG_DIR: join(root, 'config') }, git: fakeGit });
    const res = await fetch(`${app.url}/api/sites`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: site, name: 'Site' }),
    });
    id = (await res.json()).id;
  });
  after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('export: a CSV download of the chosen columns, private ones included', async () => {
    const cat = await makeCatalog('Export coins');
    const den = listOf(cat, 'Denomination');
    const nickel = den.choices.find((c) => c.label === '5¢');
    const buffalo = nickel.children.find((c) => c.label === 'Buffalo');
    const paid = fieldOf(cat, 'Price paid');
    await api(`/catalogs/${cat.id}/items`, { method: 'POST', body: { title: '1913 Buffalo, Type 1', categories: { [den.id]: [buffalo.id] }, fields: { [paid.id]: 30 } } });

    const res = await fetch(`${app.url}/api/sites/${id}/catalogs/${cat.id}/export.csv?columns=id,title,list:${den.id},field:${paid.id}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="export-coins-\d{4}-\d{2}-\d{2}\.csv"$/);
    const rows = parseCsv(await res.text());
    assert.deepEqual(rows[0], ['ID', 'Title', 'Denomination', 'Price paid']);
    assert.deepEqual(rows[1].slice(1), ['1913 Buffalo, Type 1', '5¢ > Buffalo', '30']);
    assert.match(rows[1][0], /^item_/);

    const all = parseCsv(await (await fetch(`${app.url}/api/sites/${id}/catalogs/${cat.id}/export.csv`)).text());
    assert.ok(all[0].includes('Status') && all[0].includes('Price paid'));
    assert.equal((await fetch(`${app.url}/api/sites/${id}/catalogs/nope/export.csv`)).status, 404);
  });

  it('preview: guesses the columns, says what each row would do, writes nothing', async () => {
    const cat = await makeCatalog('Preview coins');
    const csv = 'Title,Denomination,Price paid,Mystery\r\nNew one,5¢ > Buffalo,$12,?\r\nBad,,twelve,\r\nAnother,25¢ > Brand new,,\r\n';
    const { status, data } = await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: { csv } });
    assert.equal(status, 200, JSON.stringify(data));
    assert.deepEqual(data.headers, ['Title', 'Denomination', 'Price paid', 'Mystery']);
    assert.deepEqual(data.mapping.slice(0, 2), ['title', `list:${listOf(cat, 'Denomination').id}`]);
    assert.equal(data.mapping[3], null);
    assert.deepEqual(data.samples[0], ['New one', 'Bad', 'Another']);
    assert.equal(data.columns.some((c) => c.key === 'status'), false, 'only importable columns are offered');
    assert.deepEqual(data.plan.counts, { create: 2, update: 0, same: 0, error: 1 });
    assert.deepEqual(data.plan.newChoices.map((c) => c.path.join(' > ')), ['25¢ > Brand new']);
    assert.equal((await api(`/catalogs/${cat.id}/items`)).data.items.length, 0);
    const guessed = await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: { csv, mapping: null } });
    assert.equal(guessed.status, 200, 'mapping null (as the page sends first) means guess');
    assert.deepEqual(guessed.data.mapping, data.mapping);

    const unclosed = await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: { csv: 'a\n"b' } });
    assert.equal(unclosed.status, 400);
    assert.match(unclosed.data.error, /line 2/);
    assert.equal((await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: {} })).status, 400);
    const garbled = await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: { csv: 'Title,Denomination\r\nA,5\uFFFD > Buffalo\r\n' } });
    assert.equal(garbled.status, 400);
    assert.match(garbled.data.error, /CSV UTF-8/);
  });

  it('import: creates drafts, adds new categories, updates by ID, skips rows with problems', async () => {
    const cat = await makeCatalog('Import coins');
    const den = listOf(cat, 'Denomination');
    const first = 'Title,Denomination,Price paid\r\nOne,5¢ > Buffalo,$12\r\nBad,,twelve\r\nTwo,25¢ > Brand new,3\r\n';
    const { status, data } = await api(`/catalogs/${cat.id}/import`, { method: 'POST', body: { csv: first, mapping: ['title', `list:${den.id}`, `field:${fieldOf(cat, 'Price paid').id}`] } });
    assert.equal(status, 200, JSON.stringify(data));
    assert.deepEqual(data, { created: 2, updated: 0, same: 0, skipped: 1, choicesAdded: 1, publishedUpdated: [] });
    const items = (await api(`/catalogs/${cat.id}/items`)).data.items;
    assert.deepEqual(items.map((i) => i.title).sort(), ['One', 'Two']);
    assert.ok(items.every((i) => i.status === 'draft'));
    const saved = (await api(`/catalogs/${cat.id}`)).data;
    const quarter = listOf(saved, 'Denomination').choices.find((c) => c.label === '25¢');
    const brandNew = quarter.children.find((c) => c.label === 'Brand new');
    assert.ok(brandNew);
    assert.deepEqual(items.find((i) => i.title === 'Two').categories[den.id], [brandNew.id]);

    const one = items.find((i) => i.title === 'One');
    const second = `ID,Title\r\n${one.id},One (better)\r\n`;
    const again = await api(`/catalogs/${cat.id}/import`, { method: 'POST', body: { csv: second } });
    assert.deepEqual(again.data, { created: 0, updated: 1, same: 0, skipped: 0, choicesAdded: 0, publishedUpdated: [] });
    const after = (await api(`/catalogs/${cat.id}/items/${one.id}`)).data;
    assert.equal(after.title, 'One (better)');
    assert.equal(after.fields[fieldOf(cat, 'Price paid').id], 12, 'columns not in the file are kept');
  });

  it('import: without new categories, unknown paths are left off', async () => {
    const cat = await makeCatalog('No new coins');
    const csv = 'Title,Denomination\r\nA,25¢ > Never\r\n';
    const { data } = await api(`/catalogs/${cat.id}/import`, { method: 'POST', body: { csv, createChoices: false } });
    assert.deepEqual(data, { created: 1, updated: 0, same: 0, skipped: 0, choicesAdded: 0, publishedUpdated: [] });
    const saved = (await api(`/catalogs/${cat.id}`)).data;
    assert.equal(listOf(saved, 'Denomination').choices.find((c) => c.label === '25¢').children.some((c) => c.label === 'Never'), false);
  });

  it('import refuses a mapping problem, and a file too big', async () => {
    const cat = await makeCatalog('Refusing coins');
    const twice = await api(`/catalogs/${cat.id}/import`, { method: 'POST', body: { csv: 'A,B\r\n1,2\r\n', mapping: ['title', 'title'] } });
    assert.equal(twice.status, 400);
    assert.match(twice.data.problems.join(' '), /twice/);
    const huge = `Title\r\n${'x\r\n'.repeat(5001)}`;
    const big = await api(`/catalogs/${cat.id}/import/preview`, { method: 'POST', body: { csv: huge } });
    assert.equal(big.status, 413);
    assert.equal((await api(`/catalogs/${cat.id}/items`)).data.items.length, 0);
  });
});
