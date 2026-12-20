import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shortPostPlan, articleText, linkCardPlan, articleThreadPlan } from '../../src/bluesky/compose.js';

const t = (value, marks) => (marks ? { type: 'text', value, marks } : { type: 'text', value });
const p = (...children) => ({ type: 'paragraph', children });
const fig = (n) => ({ type: 'figure', attrs: { src: `/media/${n}.jpg`, alt: `alt ${n}` }, children: [] });
const li = (s) => ({ type: 'list_item', children: [p(t(s))] });

describe('bluesky compose', () => {
  it('shortPostPlan: paragraphs joined, image on post 1', () => {
    const { posts, warnings } = shortPostPlan({ blocks: [p(t('One')), p(t('Two')), fig(1)] });
    assert.equal(posts.length, 1);
    assert.equal(posts[0].text, 'One\n\nTwo');
    assert.deepEqual(posts[0].images, [{ src: '/media/1.jpg', alt: 'alt 1' }]);
    assert.equal(posts[0].card, null);
    assert.deepEqual(warnings, []);
  });

  it('shortPostPlan: a long note becomes a numbered thread, images on post 1', () => {
    const sentence = 'This is one sentence of the note. ';
    const text = sentence.repeat(20).trim(); // about 680 characters
    const { posts } = shortPostPlan({ blocks: [p(t(text)), fig(1)] });
    assert.ok(posts.length >= 3);
    for (const [i, post] of posts.entries()) {
      assert.ok([...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(post.text)].length <= 300);
      assert.ok(post.text.endsWith(` ${i + 1}/${posts.length}`));
      assert.deepEqual(post.images.length, i === 0 ? 1 : 0);
      assert.equal(post.card, null);
    }
  });

  it('shortPostPlan: a --- line forces a break, and one part has no number', () => {
    const { posts } = shortPostPlan({ blocks: [p(t('One')), p(t('---')), p(t('Two'))] });
    assert.deepEqual(posts.map((x) => x.text), ['One 1/2', 'Two 2/2']);
    assert.equal(shortPostPlan({ blocks: [p(t('Just one'))] }).posts[0].text, 'Just one');
  });

  it('shortPostPlan: keeps 4 images and warns', () => {
    const { posts, warnings } = shortPostPlan({ blocks: [p(t('x')), ...[1, 2, 3, 4, 5].map(fig)] });
    assert.equal(posts[0].images.length, 4);
    assert.deepEqual(warnings, ['A post can carry 4 images; the rest are left out.']);
  });

  it('shortPostPlan: links keep their URL in plain text', () => {
    const link = { type: 'link', attrs: { href: 'https://e.com/a' }, children: [t('here')] };
    const same = { type: 'link', attrs: { href: 'https://e.com/b' }, children: [t('https://e.com/b')] };
    const { posts } = shortPostPlan({ blocks: [p(t('See '), link, t(' and '), same)] });
    assert.equal(posts[0].text, 'See here (https://e.com/a) and https://e.com/b');
  });

  it('articleText: headings, lists, placeholders', () => {
    const { text, omitted } = articleText([
      { type: 'heading', attrs: { level: 2 }, children: [t('Title')] },
      p(t('Body')),
      { type: 'list', attrs: { ordered: false }, children: [li('item'), li('two')] },
      { type: 'list', attrs: { ordered: true }, children: [li('a'), li('b')] },
      { type: 'code_block', attrs: { language: 'js' }, children: [t('x=1')] },
      { type: 'table', children: [] },
      { type: 'blockquote', children: [p(t('quoted'))] },
    ]);
    assert.ok(text.includes('Title\n\nBody'));
    assert.ok(text.includes('• item\n• two'));
    assert.ok(text.includes('1. a\n2. b'));
    assert.ok(text.includes('[code: see the article]'));
    assert.ok(text.includes('[table: see the article]'));
    assert.ok(text.includes('quoted'));
    assert.deepEqual(omitted, { code: 1, table: 1, embed: 0 });
  });

  it('articleText: other blocks count as embeds', () => {
    const { text, omitted } = articleText([{ type: 'card', children: [] }, { type: 'component', tag: 'x' }]);
    assert.equal(text, '[embed: see the article]\n\n[embed: see the article]');
    assert.equal(omitted.embed, 2);
  });

  it('linkCardPlan: card from meta, long text warns', () => {
    const doc = { meta: { title: 'T', description: 'D', image: '/media/x.jpg' }, blocks: [] };
    const r = linkCardPlan(doc, { pageUrl: 'https://s.com/p/', text: 'hi' });
    assert.deepEqual(r.posts[0].card, { uri: 'https://s.com/p/', title: 'T', description: 'D', image: '/media/x.jpg' });
    assert.equal(r.posts[0].text, 'hi');
    assert.deepEqual(r.warnings, []);
    const long = linkCardPlan({ meta: {} }, { pageUrl: 'https://s.com/', text: 'x'.repeat(301) });
    assert.deepEqual(long.warnings, ['Your text is over 300 characters.']);
    assert.equal(long.posts[0].card.image, null);
    assert.equal(long.posts[0].card.title, '');
  });

  it('articleThreadPlan: card on post 1, warns past 10 posts', () => {
    const blocks = Array.from({ length: 12 }, (_, i) => p(t(`Para ${i} ` + 'word '.repeat(50))));
    const r = articleThreadPlan({ meta: { title: 'T', description: 'D' }, blocks }, { pageUrl: 'https://s.com/p/' });
    assert.ok(r.posts.length > 10);
    assert.ok(r.posts[0].card);
    assert.equal(r.posts[1].card, null);
    assert.deepEqual(r.warnings, [`This thread is ${r.posts.length} posts long.`]);
    assert.deepEqual(r.omitted, { code: 0, table: 0, embed: 0 });
  });

  describe('fix round 1', () => {
    const code = { type: 'code_block', attrs: {}, children: [t('x')] };
    it('nested code, table and callout in list items and quotes get placeholders and counts', () => {
      const { text, omitted } = articleText([
        { type: 'list', attrs: {}, children: [{ type: 'list_item', children: [p(t('x')), code] }] },
        { type: 'blockquote', children: [p(t('q')), code, { type: 'table', children: [] }] },
      ]);
      assert.ok(text.includes('• x\n  [code: see the article]'));
      assert.ok(text.includes('q\n\n[code: see the article]\n\n[table: see the article]'));
      assert.deepEqual(omitted, { code: 2, table: 1, embed: 0 });
    });
    it('nested lists indent; empty items give no bare bullet', () => {
      const inner = { type: 'list', attrs: {}, children: [li('deep')] };
      const { text } = articleText([{ type: 'list', attrs: {}, children: [{ type: 'list_item', children: [p(t('top')), inner] }, { type: 'list_item', children: [] }] }]);
      assert.equal(text, '• top\n  • deep');
    });
    it('callout, collapsible and definition list are flattened to text', () => {
      const { text, omitted } = articleText([
        { type: 'callout', attrs: { variant: 'note' }, children: [p(t('careful'))] },
        { type: 'collapsible', attrs: { summary: 'Why?' }, children: [p(t('because'))] },
        { type: 'definition_list', children: [
          { type: 'definition_term', children: [t('CSS')] },
          { type: 'definition_desc', children: [p(t('styles'))] },
        ] },
      ]);
      assert.equal(text, 'careful\n\nWhy?\nbecause\n\nCSS: styles');
      assert.deepEqual(omitted, { code: 0, table: 0, embed: 0 });
    });
    it('inline components keep their text', () => {
      const c = { type: 'component', tag: 'abbr-x', children: [t('HTML')] };
      const { text } = articleText([p(t('Use '), c, t(' now'), { type: 'footnote_ref', attrs: { id: '1' } })]);
      assert.equal(text, 'Use HTML now');
    });
  });
});
