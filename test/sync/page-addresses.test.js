import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReservedPaths, reservedPrefixes, reservedEntries, addressProblem } from '../../src/sync/page-addresses.js';
import { catalogPageFolder } from '../../src/catalogs/page-folder.js';

let site;
beforeEach(() => { site = mkdtempSync(join(tmpdir(), 'vp-addr-')); });
afterEach(() => rmSync(site, { recursive: true, force: true }));

const writeConfig = (name, value) => {
  mkdirSync(join(site, 'config'), { recursive: true });
  writeFileSync(join(site, 'config', name), typeof value === 'string' ? value : JSON.stringify(value));
};
const page = (id, slug) => ({ id, meta: { collection: 'pages', slug } });

describe('readReservedPaths', () => {
  it('reads config/vp.json reservedPaths, without slashes at the ends', () => {
    writeConfig('vp.json', { theme: 'x', reservedPaths: ['notes/', '/media/', 'a/b/', '', 3] });
    assert.deepEqual(readReservedPaths(site), ['notes', 'media', 'a/b']);
  });

  it('is empty when the file or key is absent or invalid', () => {
    assert.deepEqual(readReservedPaths(site), []);
    writeConfig('vp.json', '{ not json');
    assert.deepEqual(readReservedPaths(site), []);
    writeConfig('vp.json', { reservedPaths: 'notes/' });
    assert.deepEqual(readReservedPaths(site), []);
  });
});

describe('catalogPageFolder', () => {
  it('is /collections/<slug>/ outside a section, else the section slug (its id without one)', () => {
    const sections = [{ id: 'art', slug: 'gallery' }, { id: 'music' }];
    assert.equal(catalogPageFolder({ slug: 'games' }, sections), 'collections/games');
    assert.equal(catalogPageFolder({ slug: 'games', section: 'art' }, sections), 'gallery');
    assert.equal(catalogPageFolder({ slug: 'games', section: 'music' }, sections), 'music');
    assert.equal(catalogPageFolder({ slug: 'games', section: 'gone' }, sections), 'gone');
  });
});

describe('reservedPrefixes', () => {
  it('collects collection folders, program areas, catalog page folders and reservedPaths', () => {
    writeConfig('vp.json', { reservedPaths: ['assets/', '.well-known/'] });
    writeConfig('sections.json', [{ id: 'art', slug: 'gallery' }]);
    const reserved = reservedPrefixes({
      siteDir: site,
      collectionsConfig: { articles: { path: '/writing/' }, pages: { path: '' } },
      programs: { areas: [{ path: 'demos' }, { path: 'labs' }] },
      catalogs: [{ slug: 'games' }, { slug: 'paintings', section: 'art', items: [{ slug: 'x' }, { slug: 'y' }] }],
    });
    for (const prefix of ['posts', 'notes', 'writing', 'demos', 'labs', 'collections/games', 'gallery/x', 'gallery/y', 'assets', '.well-known']) {
      assert.ok(reserved.includes(prefix), `${prefix} in ${reserved.join(', ')}`);
    }
    assert.ok(!reserved.includes(''), 'no empty prefix');
    assert.ok(!reserved.includes('gallery'), 'a section root stays free for its page');
    assert.ok(reserved.every((r) => !r.startsWith('/') && !r.endsWith('/')));
  });

  it("reserves Cook's own src/ folders (layouts, includes, components, media, assets, catalogs) (I3)", () => {
    const reserved = reservedEntries({ siteDir: site });
    for (const name of ['layouts', 'includes', 'components', 'media', 'assets', 'catalogs']) {
      assert.ok(reserved.some((e) => e.prefix === name), `${name} in ${reserved.map((e) => e.prefix).join(', ')}`);
      assert.match(addressProblem(`${name}/x`, { reserved }), new RegExp(`"/${name}/" is used by `));
    }
    assert.equal(addressProblem('layouts-guide', { reserved }), null);
  });

  it('reads program areas from config/programs.json when not given', () => {
    writeConfig('programs.json', { areas: [{ path: 'demos' }], programs: [] });
    assert.ok(reservedPrefixes({ siteDir: site }).includes('demos'));
  });

  it('a broken programs.json reserves no areas', () => {
    writeConfig('programs.json', '{ nope');
    assert.ok(reservedPrefixes({ siteDir: site }).includes('posts'));
  });
});

describe('a catalog in a section', () => {
  it('reserves its item folders only: the section page and other pages under it stay allowed', () => {
    const reserved = reservedEntries({ siteDir: site, catalogs: [{ slug: 'paintings', title: 'Paintings', section: 'art', items: [{ slug: 'x' }] }] });
    assert.equal(addressProblem('art', { reserved }), null);
    assert.equal(addressProblem('art/other', { reserved }), null);
    assert.equal(addressProblem('art/x', { reserved }), '"/art/x/" is used by the collection "Paintings": choose another address.');
    assert.match(addressProblem('art/x/deeper', { reserved }), /"\/art\/x\/"/);
  });
});

describe('addressProblem', () => {
  const base = { reserved: ['notes', 'collections/games'], docs: [], selfId: 'doc_me' };

  it('refuses an invalid address', () => {
    assert.match(addressProblem('About/', base), /address/i);
    assert.match(addressProblem('a--b', base), /address/i);
  });

  it('refuses an address under a reserved prefix, per segment', () => {
    assert.match(addressProblem('notes', base), /"\/notes\/" is used by .*: choose another address\./);
    assert.match(addressProblem('notes/x', base), /\/notes\//);
    assert.equal(addressProblem('notes-archive', base), null);
    assert.match(addressProblem('collections/games/x', base), /\/collections\/games\//);
    assert.equal(addressProblem('collections', base), null);
  });

  it('names what uses a reserved prefix when told', () => {
    const reserved = [{ prefix: 'notes', what: 'the notes collection' }];
    assert.equal(addressProblem('notes/x', { ...base, reserved }), '"/notes/" is used by the notes collection: choose another address.');
  });

  it('refuses an address another page uses; its own is fine', () => {
    const docs = [page('doc_other', 'about'), page('doc_me', 'me'), { id: 'doc_post', meta: { collection: 'posts', slug: 'me' } }];
    assert.equal(addressProblem('about', { ...base, docs }), 'Another page already uses /about/.');
    assert.equal(addressProblem('me', { ...base, docs }), null);
    assert.equal(addressProblem('about', { ...base, docs, selfId: 'doc_other' }), null);
  });

  it('home is never reserved', () => {
    assert.equal(addressProblem('index', { ...base, reserved: ['notes'] }), null);
    assert.equal(addressProblem('index', { ...base, docs: [page('doc_home', 'index')] }), 'Another page already uses /.');
  });
});
