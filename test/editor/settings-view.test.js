import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  statusBox, collectionOptions, urlPrefix, publishedDay, featuredModel, appearanceModel, pageThemeChoices, layoutChoices,
  addressField, addressInput, layoutShowsContent, layoutContentNote, documentSection, sectionField,
} from '../../editor/assets/js/settings-view.js';

const NOT_LIVE = "Your saved edits aren't on the live site yet. Update builds the site and pushes them.";

describe('statusBox', () => {
  // Noon on Nov 3 local time: Nov 3 in any time zone the tests run in
  const published = { status: 'published', published: new Date(2026, 10, 3, 12).toISOString() };

  it('a published post with its edits live: the date, no note', () => {
    assert.deepEqual(statusBox(published, { liveOutOfDate: false, locale: 'en-US' }),
      { title: 'Published Nov 3, 2026', note: null });
  });

  it('a published post with saved edits not live: the date and the Update note', () => {
    assert.deepEqual(statusBox(published, { liveOutOfDate: true, locale: 'en-US' }),
      { title: 'Published Nov 3, 2026', note: NOT_LIVE });
  });

  it('a published post without a date: just "Published"', () => {
    assert.equal(statusBox({ status: 'published' }, { liveOutOfDate: false }).title, 'Published');
  });

  it('a draft: what Publish does', () => {
    assert.deepEqual(statusBox({ status: 'draft' }, { liveOutOfDate: false }),
      { title: 'Draft', note: 'Publish builds the site and puts this post live.' });
  });

  it('a draft never shows the not-live note', () => {
    assert.equal(statusBox({ status: 'draft' }, { liveOutOfDate: true }).note, 'Publish builds the site and puts this post live.');
  });
});

describe('collectionOptions', () => {
  const config = { posts: {}, notes: { path: 'n' }, pages: {} };

  it("the config's names in order, when the current one is among them", () => {
    assert.deepEqual(collectionOptions(config, 'notes'), ['posts', 'notes', 'pages']);
  });

  it('keeps the current collection when the config does not list it', () => {
    assert.deepEqual(collectionOptions(config, 'recipes'), ['posts', 'notes', 'pages', 'recipes']);
  });

  it('no config: just the current collection', () => {
    assert.deepEqual(collectionOptions({}, 'posts'), ['posts']);
    assert.deepEqual(collectionOptions(null, 'posts'), ['posts']);
  });

  it('no current collection: just the config', () => {
    assert.deepEqual(collectionOptions(config, ''), ['posts', 'notes', 'pages']);
  });
});

describe('urlPrefix', () => {
  it('/<collection>/ by default', () => {
    assert.equal(urlPrefix('posts', {}), '/posts/');
    assert.equal(urlPrefix('notes', undefined), '/notes/');
  });

  it("the config's path when it sets one", () => {
    assert.equal(urlPrefix('notes', { notes: { path: '/journal/' } }), '/journal/');
    assert.equal(urlPrefix('notes', { notes: { path: 'blog/notes' } }), '/blog/notes/');
  });

  it('pages (or an empty path) sit at the root', () => {
    assert.equal(urlPrefix('pages', {}), '/');
    assert.equal(urlPrefix('posts', { posts: { path: '' } }), '/');
  });

  it("matches postUrlPath's rule", async () => {
    const { postUrlPath } = await import('../../src/sync/paths.js');
    const config = { notes: { path: 'journal' } };
    for (const collection of ['posts', 'notes', 'pages']) {
      assert.equal(urlPrefix(collection, config) + 'hello/', postUrlPath({ meta: { slug: 'hello', collection } }, config));
    }
  });
});

describe('publishedDay', () => {
  it('a date-only value keeps its written day in any time zone', () => {
    // Run under TZ=America/Los_Angeles too (see npm test note in the report); the check is the same either way
    assert.equal(publishedDay({ published: '2026-11-03' }, 'en-US'), 'Nov 3, 2026');
    assert.equal(statusBox({ status: 'published', published: '2026-11-03' }, { liveOutOfDate: false, locale: 'en-US' }).title,
      'Published Nov 3, 2026');
  });

  it('a full timestamp is shown in local time, as before', () => {
    const value = '2026-11-03T12:00:00.000Z';
    const expected = new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    assert.equal(publishedDay({ published: value }, 'en-US'), expected);
  });

  it('no date, or not a date: empty', () => {
    assert.equal(publishedDay({}, 'en-US'), '');
    assert.equal(publishedDay({ published: 'soon' }, 'en-US'), '');
  });
});

describe('featuredModel', () => {
  it('set: the src and its file name', () => {
    assert.deepEqual(featuredModel({ image: '/media/garden-3f9a2c.jpg' }), { set: true, src: '/media/garden-3f9a2c.jpg', name: 'garden-3f9a2c.jpg' });
  });

  it('set to a URL outside /media/: named by the URL', () => {
    assert.deepEqual(featuredModel({ image: 'https://x.test/a.png' }), { set: true, src: 'https://x.test/a.png', name: 'https://x.test/a.png' });
  });

  it('unset (absent, null or empty)', () => {
    const none = { set: false, src: null, name: null };
    assert.deepEqual(featuredModel({}), none);
    assert.deepEqual(featuredModel({ image: null }), none);
    assert.deepEqual(featuredModel({ image: '' }), none);
    assert.deepEqual(featuredModel(null), none);
  });
});

describe('appearanceModel', () => {
  const T = [
    { id: 'default', name: 'Default', href: null },
    { id: 'swiss', name: 'Swiss', href: '/s/swiss.css' },
    { id: '8bit', name: '8bit', href: '/s/8bit.css' },
    { id: 'night', name: 'Night Owl', href: '/s/night.css', custom: true, only: 'dark' },
    { id: 'vp-site', name: 'vp-site', href: '/s/vp-site.css' },
  ];

  it('site theme: radio on site, no cards', () => {
    const m = appearanceModel({}, { setting: { name: 'swiss' }, themes: T });
    assert.equal(m.own, false); assert.equal(m.siteName, 'Swiss'); assert.equal(m.note, null);
    assert.deepEqual(m.cards, []);
  });

  it('own theme with article scope: the note names both keys', () => {
    const m = appearanceModel({ theme: '8bit', themeScope: 'article' }, { setting: { name: 'swiss' }, themes: T });
    assert.equal(m.note, 'Saved with this post as theme: "8bit", themeScope: "article". The site theme and other pages are unchanged.');
    assert.equal(m.cards.find(c => c.id === '8bit').pressed, true);
    assert.equal(m.scope, 'article');
  });

  it('own theme, page scope: the note names the theme only; cards: current, custom, list, without the adjustments', () => {
    const m = appearanceModel({ theme: '8bit', themeScope: 'page' }, { setting: { name: 'swiss', adjust: 'vp-site' }, themes: T, siteId: 's 1' });
    assert.equal(m.own, true); assert.equal(m.scope, 'page');
    assert.equal(m.note, 'Saved with this post as theme: "8bit". The site theme and other pages are unchanged.');
    assert.equal(m.noteKeys, 'theme: "8bit"');
    assert.deepEqual(m.cards.map((c) => c.id), ['8bit', 'night', 'default', 'swiss']);
    assert.equal(m.toggleText, null);
    assert.deepEqual(m.cards.find((c) => c.id === 'night'), { id: 'night', name: 'Night Owl', pressed: false, only: 'dark' });
    assert.equal(m.adjustHref, '/app/site.html?site=s%201&section=theme');
  });

  it('an empty themeScope counts as page; an unsafe theme counts as none', () => {
    assert.equal(appearanceModel({ theme: '8bit', themeScope: '' }, { setting: null, themes: T }).scope, 'page');
    assert.equal(appearanceModel({ theme: 'Retro!' }, { setting: null, themes: T }).own, false);
  });

  it('a post whose own theme the site\'s Vanilla Breeze does not have gets a note', () => {
    const m = appearanceModel({ theme: 'amber' }, { setting: { name: 'swiss' }, themes: T, vb: { source: 'site' } });
    assert.equal(m.own, true);
    assert.equal(m.unknown, 'This site\'s Vanilla Breeze has no theme "amber". Pick another theme for this post.');
    assert.equal(m.cards.some((c) => c.pressed), false);
    assert.equal(appearanceModel({ theme: '8bit' }, { setting: { name: 'swiss' }, themes: T, vb: { source: 'site' } }).unknown, null);
    assert.equal(appearanceModel({}, { setting: { name: 'swiss' }, themes: T, vb: { source: 'site' } }).unknown, null);
    assert.equal(appearanceModel({ theme: 'amber' }, { setting: { name: 'swiss' }, themes: T, vb: { source: 'vp' } }).unknown, null);
  });

  it('no theme setting: the site theme is Default', () => {
    assert.equal(appearanceModel({}, { setting: null, themes: T }).siteName, 'Default');
    assert.equal(appearanceModel({}, { setting: null, themes: [] }).siteName, 'Default');
  });

  it('the first 8 cards, then "All N themes" expands in place', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `T${i}` }));
    const own = { theme: 't10' };
    const m = appearanceModel(own, { setting: null, themes: many });
    assert.equal(m.cards.length, 8); assert.equal(m.cards[0].id, 't10'); assert.equal(m.total, 12);
    assert.equal(m.toggleText, 'All 12 themes');
    const all = appearanceModel(own, { setting: null, themes: many, expanded: true });
    assert.equal(all.cards.length, 12); assert.equal(all.toggleText, 'Fewer themes');
    assert.equal(appearanceModel({}, { setting: null, themes: many }).toggleText, null);
  });
});

describe('pageThemeChoices', () => {
  it('current first, then custom themes, then the list; never the adjustments', () => {
    const T = [{ id: 'a' }, { id: 'b', custom: true }, { id: 'vp-site' }, { id: 'c' }, { id: 'adj' }];
    assert.deepEqual(pageThemeChoices({ setting: { adjust: 'adj' }, themes: T }, 'c').map((t) => t.id), ['c', 'b', 'a']);
    assert.deepEqual(pageThemeChoices({ setting: null, themes: T }).map((t) => t.id), ['b', 'a', 'c', 'adj']);
  });
});

describe('layoutChoices', () => {
  const listing = { layouts: [
    { name: 'base', label: 'Base', abstract: true, usable: true },
    { name: 'wide', label: 'Wide', usable: true },
    { name: 'article', label: 'Article', usable: true },
    { name: 'kid', label: 'Child', usable: false },
  ] };
  it('the collection default first, then non-abstract layouts by label, unusable ones disabled', () => {
    assert.deepEqual(layoutChoices(listing, { collectionLayout: 'stack' }), [
      { value: '', label: 'Collection default (stack)' },
      { value: 'article', label: 'Article' },
      { value: 'kid', label: 'Child', disabled: true },
      { value: 'wide', label: 'Wide' },
    ]);
  });
  it('a current layout the listing lacks is appended as (missing)', () => {
    const out = layoutChoices(listing, { collectionLayout: 'stack', current: 'gone' });
    assert.deepEqual(out.at(-1), { value: 'gone', label: 'gone (missing)' });
  });
  it('a listed current layout is not duplicated; an abstract one counts as listed', () => {
    assert.equal(layoutChoices(listing, { current: 'wide' }).length, 4);
    assert.equal(layoutChoices(listing, { current: 'base' }).length, 4);
  });
  it('no listing (the fetch failed): the default plus the current value as missing', () => {
    assert.deepEqual(layoutChoices(null, { collectionLayout: 'stack', current: 'wide' }), [
      { value: '', label: 'Collection default (stack)' },
      { value: 'wide', label: 'wide (missing)' },
    ]);
    assert.equal(layoutChoices(null, {}).length, 1);
  });
});

import { accessModel } from '../../editor/assets/js/settings-view.js';

describe('accessModel', () => {
  const enabled = (m) => m.options.filter((o) => !o.disabled).map((o) => o.value);
  it('public by default, no section: all three choices, no line', () => {
    const m = accessModel({}, null);
    assert.deepEqual(m.options.map((o) => o.label), ['Public', 'Friends', 'Private']);
    assert.equal(m.value, 'public');
    assert.equal(m.line, null);
    assert.equal(m.note, null);
    assert.deepEqual(enabled(m), ['public', 'friends', 'private']);
  });
  it("a friends section: the line, Public disabled, stored level kept when higher", () => {
    const m = accessModel({ access: 'private' }, { label: 'Art', access: 'friends' });
    assert.equal(m.line, 'Section: Art — 🔒 Friends');
    assert.equal(m.value, 'private');
    assert.deepEqual(enabled(m), ['friends', 'private']);
    assert.equal(m.note, null);
  });
  it('a stored level below the section shows the section level, with a note, and never rewrites', () => {
    const m = accessModel({ access: 'public' }, { label: 'Art', access: 'private' });
    assert.equal(m.line, 'Section: Art — 🔒 Private');
    assert.equal(m.value, 'private');
    assert.deepEqual(enabled(m), ['private']);
    assert.match(m.note, /Private/);
  });
  it('a public or unknown section shows nothing', () => {
    assert.equal(accessModel({}, { label: 'Art', access: 'public' }).line, null);
    assert.equal(accessModel({}, { label: 'Art', access: null }).line, null);
  });
  it('an unknown stored level is shown as private', () => {
    assert.equal(accessModel({ access: 'members' }, null).value, 'private');
  });
});

describe('addressField', () => {
  it('a page: Address, a / prefix and no /pages/', () => {
    const f = addressField({ collection: 'pages', slug: 'node-tutorial/setup' }, { pages: {} });
    assert.equal(f.label, 'Address');
    assert.equal(f.prefix, '/');
    assert.equal(f.value, 'node-tutorial/setup');
    assert.equal(f.readOnly, false);
    assert.equal(f.hint, 'Use / for folders, as in node-tutorial/setup.');
  });

  it('the home page shows / read-only', () => {
    const f = addressField({ collection: 'pages', slug: 'index' }, {});
    assert.deepEqual(f, { label: 'Address', prefix: '/', value: '', hint: 'The home page. Its address can\'t change.', readOnly: true });
  });

  it('posts are unchanged: URL with the collection prefix', () => {
    assert.deepEqual(addressField({ collection: 'posts', slug: 'hello' }, {}),
      { label: 'URL', prefix: '/posts/', value: 'hello', hint: null, readOnly: false });
    assert.equal(addressField({ collection: 'notes', slug: 'n1' }, { notes: { path: 'journal' } }).prefix, '/journal/');
    assert.equal(addressField({ slug: 'x' }, {}).prefix, '/posts/');
  });
});

describe('addressInput', () => {
  it('trims spaces and slashes at the ends; a valid address has no error', () => {
    assert.deepEqual(addressInput(' /about/me/ '), { slug: 'about/me', error: null });
    assert.deepEqual(addressInput('index'), { slug: 'index', error: null });
  });

  it('an address the rules refuse: an error, as isValidAddress says', () => {
    const msg = 'Use lowercase letters, digits, - . _ and / between folders.';
    for (const bad of ['', '/', 'About', 'a//b', 'a--b', '../x', 'a/index']) {
      assert.deepEqual(addressInput(bad), { slug: null, error: msg }, bad);
    }
  });
});

describe('layoutShowsContent', () => {
  it('true when the layout places ${content}', () => {
    assert.equal(layoutShowsContent('<html><body><main>${content}</main></body></html>'), true);
    assert.equal(layoutShowsContent('<main>${ content }</main>'), true);
  });

  it('false without it, or only in a comment', () => {
    assert.equal(layoutShowsContent('<html><body><header>${title}</header></body></html>'), false);
    assert.equal(layoutShowsContent('<body><!-- ${content} --></body>'), false);
    assert.equal(layoutShowsContent(''), false);
    assert.equal(layoutShowsContent(null), false);
  });
});

describe('layoutContentNote', () => {
  const NOTE = "This layout doesn't show the page's text.";
  const listing = { layouts: [{ name: 'page', showsContent: true }, { name: 'cards', showsContent: false }, { name: 'old' }] };

  it("a page whose layout doesn't show ${content}: the note", () => {
    assert.equal(layoutContentNote({ collection: 'pages', layout: 'cards' }, listing), NOTE);
  });

  it('the collection default counts when the page has no layout of its own', () => {
    assert.equal(layoutContentNote({ collection: 'pages', layout: '' }, listing, 'cards'), NOTE);
    assert.equal(layoutContentNote({ collection: 'pages' }, listing, 'page'), null);
  });

  it('none when the layout shows it, is unknown, or the document is not a page', () => {
    assert.equal(layoutContentNote({ collection: 'pages', layout: 'page' }, listing), null);
    assert.equal(layoutContentNote({ collection: 'pages', layout: 'old' }, listing), null);
    assert.equal(layoutContentNote({ collection: 'pages', layout: 'gone' }, listing), null);
    assert.equal(layoutContentNote({ collection: 'pages', layout: 'cards' }, null), null);
    assert.equal(layoutContentNote({ collection: 'posts', layout: 'cards' }, listing), null);
  });
});

describe('documentSection and sectionField', () => {
  const sections = [
    { id: 'art', label: 'Art', access: 'friends' },
    { id: 'code', slug: 'software', label: 'Code', access: null },
  ];

  it("a page's section: its own, else the one its first folder names (slug, else id)", () => {
    assert.equal(documentSection({ collection: 'pages', slug: 'art/sketches' }, sections).id, 'art');
    assert.equal(documentSection({ collection: 'pages', slug: 'software/x' }, sections).id, 'code');
    assert.equal(documentSection({ collection: 'pages', slug: 'code/x' }, sections), null);
    assert.equal(documentSection({ collection: 'pages', slug: 'art', section: 'code' }, sections).id, 'code');
    assert.equal(documentSection({ collection: 'pages', slug: 'index' }, sections), null);
  });

  it('a post: only its own section (the address rule is for pages)', () => {
    assert.equal(documentSection({ collection: 'posts', slug: 'art' }, sections), null);
    assert.equal(documentSection({ collection: 'posts', slug: 'x', section: 'art' }, sections).id, 'art');
  });

  it("a page at /art/ is Friends with no section field (the panel's access)", () => {
    const meta = { collection: 'pages', slug: 'art/x' };
    assert.equal(accessModel(meta, documentSection(meta, sections)).value, 'friends');
  });

  it('the Section select: shown for pages, the sections, the page\'s own value', () => {
    const f = sectionField({ collection: 'pages', slug: 'about', section: 'code' }, sections);
    assert.equal(f.shown, true);
    assert.equal(f.value, 'code');
    assert.deepEqual(f.options, [
      { value: '', label: 'None' }, { value: 'art', label: 'Art' }, { value: 'code', label: 'Code' },
    ]);
  });

  it('with no section of its own, the first choice names the one its address gives', () => {
    const f = sectionField({ collection: 'pages', slug: 'art/x' }, sections);
    assert.equal(f.value, '');
    assert.deepEqual(f.options[0], { value: '', label: 'From the address (Art)' });
  });

  it('a section the site no longer has is kept, marked missing; posts: not shown', () => {
    assert.deepEqual(sectionField({ collection: 'pages', slug: 'a', section: 'gone' }, sections).options.at(-1),
      { value: 'gone', label: 'gone (missing)' });
    assert.equal(sectionField({ collection: 'posts', slug: 'a' }, sections).shown, false);
  });
});
