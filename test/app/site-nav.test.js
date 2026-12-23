import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, LATER, sectionFromSearch, sectionHref, collectionFromSearch } from '../../app/assets/js/site-nav.js';

test('sections and later items', () => {
  assert.deepEqual(SECTIONS, ['posts', 'pages', 'media', 'examples', 'programs', 'components', 'theme', 'layouts', 'social', 'collections']);
  assert.deepEqual(LATER, ['Analytics']);
});

test('sectionFromSearch: a known section, else the stored list, else pages', () => {
  assert.equal(sectionFromSearch('?site=a&section=media'), 'media');
  assert.equal(sectionFromSearch('?site=a&section=examples'), 'examples');
  assert.equal(sectionFromSearch('?site=a&section=theme'), 'theme');
  assert.equal(sectionFromSearch('?site=a&section=programs'), 'programs');
  assert.equal(sectionFromSearch('?site=a&section=social'), 'social');
  assert.equal(sectionFromSearch('?site=a&section=collections&catalog=c'), 'collections');
  assert.equal(sectionFromSearch('?site=a&section=nope'), 'pages');
  assert.equal(sectionFromSearch('?site=a'), 'pages');
  assert.equal(sectionFromSearch(''), 'pages');
});

test('sectionFromSearch: nothing in the URL opens the stored list', () => {
  assert.equal(sectionFromSearch('?site=a', 'media'), 'media');
  assert.equal(sectionFromSearch('?site=a', 'posts'), 'posts');
  assert.equal(sectionFromSearch('?site=a', 'collections'), 'collections');
  assert.equal(sectionFromSearch('', 'theme'), 'theme');
});

test('sectionFromSearch: a stored value not in SECTIONS falls back to pages', () => {
  assert.equal(sectionFromSearch('?site=a', 'nope'), 'pages');
  assert.equal(sectionFromSearch('?site=a', 'Analytics'), 'pages');
  assert.equal(sectionFromSearch('?site=a', ''), 'pages');
  assert.equal(sectionFromSearch('?site=a', null), 'pages');
  assert.equal(sectionFromSearch('?site=a', undefined), 'pages');
});

test('sectionFromSearch: ?section= and ?collection= in the URL win over the stored list', () => {
  assert.equal(sectionFromSearch('?site=a&section=examples', 'media'), 'examples');
  assert.equal(sectionFromSearch('?site=a&collection=pages', 'media'), 'pages');
  assert.equal(sectionFromSearch('?site=a&collection=notes', 'media'), 'posts');
  assert.equal(sectionFromSearch('?site=a&section=nope', 'media'), 'media');
});

test('sectionHref: encodes the site, omits section for posts', () => {
  assert.equal(sectionHref('my blog', 'theme'), 'site.html?site=my%20blog&section=theme');
  assert.equal(sectionHref('a', 'posts'), 'site.html?site=a');
});

test('sectionFromSearch: ?collection= opens that collection\'s list; ?section= wins', () => {
  assert.equal(sectionFromSearch('?site=a&collection=pages'), 'pages');
  assert.equal(sectionFromSearch('?site=a&collection=notes'), 'posts');
  assert.equal(sectionFromSearch('?site=a&collection=posts'), 'posts');
  assert.equal(sectionFromSearch('?site=a&collection=recipes'), 'posts');
  assert.equal(sectionFromSearch('?site=a&section=media&collection=pages'), 'media');
  assert.equal(collectionFromSearch('?site=a&collection=notes'), 'notes');
  assert.equal(collectionFromSearch('?site=a'), null);
});
