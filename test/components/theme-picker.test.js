import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { render } from '../../src/renderers/html.js';
import { renderRegions } from '../../src/renderers/html.js';
import { CATALOG } from '../../src/components/catalog.js';
import { describeComponents, componentIndex } from '../../src/components/describe.js';
import { validate } from '../../src/schema/validate.js';
import { initialAttrs } from '../../editor/assets/js/component-model.js';

const { document } = parseHTML('<!doctype html><html><body></body></html>');
let saved;
before(() => { saved = globalThis.document; globalThis.document = document; });
after(() => { globalThis.document = saved; });

const vb = CATALOG.find((e) => e.package === 'vanilla-breeze');
const entry = vb.elements.find((e) => e.tag === 'theme-picker');
const index = () => componentIndex(describeComponents({ siteDir: null, vpRoot: process.cwd() }), { enabledOnly: false });
const node = { type: 'component', tag: 'theme-picker', attrs: { scope: 'page', themes: '8bit nord', variant: 'popover' } };
const meta = { title: 'T', slug: 't', collection: 'posts', status: 'draft' };

describe('theme-picker: catalog', () => {
  it('is in the bundled VB entry with page-only defaults', () => {
    assert.ok(entry, 'theme-picker listed');
    assert.equal(entry.label, 'Theme picker');
    assert.equal(entry.group, 'Layout');
    assert.equal(entry.kind, 'none');
    assert.equal(entry.description, "Lets readers change this page's theme.");
    assert.deepEqual(entry.defaults, { scope: 'page', variant: 'popover' });
    assert.deepEqual(entry.advanced, ['swatches', 'data-label-panel', 'data-label-trigger']);
    assert.ok(!entry.advanced.includes('themes'), 'themes is a main setting');
  });
  it('describes scope, themes, variant and swatches whatever the installed manifest says', () => {
    const by = Object.fromEntries(index().get('theme-picker').attributes.map((a) => [a.name, a]));
    assert.deepEqual(by.scope.enum, ['site', 'page']);
    assert.equal(by.scope.default, 'site');
    assert.equal(by.scope.description, 'page: choices change only this page and are not saved');
    assert.equal(by.themes.type, 'string');
    assert.deepEqual(by.variant.enum, ['popover', 'inline']);
    assert.equal(by.swatches.type, 'boolean');
    assert.ok(by['data-label-panel'] && by['data-label-trigger']);
  });
  it('never leaks the catalog-only `newer` marker into the described attributes', () => {
    const attrs = index().get('theme-picker').attributes;
    assert.ok(attrs.length > 0);
    for (const a of attrs) assert.ok(!('newer' in a), `${a.name} carries newer`);
  });
  it('inserts with scope page and variant popover', () => {
    assert.deepEqual(initialAttrs(index().get('theme-picker')).attrs, { scope: 'page', variant: 'popover' });
  });
});

describe('theme-picker: document round trip', () => {
  const html = '<theme-picker scope="page" themes="8bit nord" variant="popover"></theme-picker>';
  it('validates and renders in the body', () => {
    const doc = { id: 'doc_tp', meta, blocks: [node] };
    const r = validate(doc, { components: index() });
    assert.equal(r.valid, true, r.errors.join('; '));
    assert.ok(render(doc).includes(html), render(doc));
  });
  it('validates and renders in the aside slot', () => {
    const doc = { id: 'doc_tp2', meta, blocks: [], regions: { aside: [node] } };
    const r = validate(doc, { components: index() });
    assert.equal(r.valid, true, r.errors.join('; '));
    assert.ok(renderRegions(doc).includes(`<template slot="aside">${html}</template>`), renderRegions(doc));
  });
});
