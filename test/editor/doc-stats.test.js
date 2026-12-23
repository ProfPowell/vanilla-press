import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { docStats, textStats } from '../../editor/assets/js/doc-stats.js';

const para = (value) => ({ type: 'paragraph', children: [{ type: 'text', value }] });
const words = (n) => Array.from({ length: n }, () => 'w').join(' ');

describe('docStats', () => {
  it('counts title and paragraph words', () => {
    assert.equal(docStats({ title: 'Hello world', blocks: [para('one two three')] }).words, 5);
  });
  it('counts words in nested containers and across marks', () => {
    const list = { type: 'list', children: [{ type: 'list_item', children: [{ type: 'paragraph', children: [
      { type: 'text', value: 'foo' }, { type: 'text', value: 'bar', marks: ['bold'] }, { type: 'text', value: ' baz' }] }] }] };
    assert.equal(docStats({ blocks: [list] }).words, 2);
  });
  it('code blocks add characters, not words', () => {
    const s = docStats({ blocks: [para('hi'), { type: 'code_block', value: 'const a = 1;\nlet b' }] });
    assert.equal(s.words, 1);
    assert.equal(s.characters, 2 + 'const a = 1;let b'.length);
  });
  it('minutes', () => {
    assert.equal(docStats({ blocks: [para(words(230))] }).minutes, 1);
    assert.equal(docStats({ blocks: [para(words(231))] }).minutes, 2);
    assert.equal(docStats({ blocks: [] }).minutes, 0);
  });
  it('punctuation alone is not a word', () => {
    assert.equal(textStats('a -- b').words, 2);
  });
  it('2,000 paragraphs in under 50 ms', () => {
    const blocks = Array.from({ length: 2000 }, (_, i) => para(`paragraph number ${i} has some words in it`));
    const t = performance.now();
    const s = docStats({ title: 'T', blocks });
    assert.ok(performance.now() - t < 50);
    assert.equal(s.words, 1 + 2000 * 8);
  });
});

describe('textStats', () => {
  it('counts a selection', () => {
    assert.deepEqual(textStats('two words\nhere'), { words: 3, characters: 13 });
    assert.deepEqual(textStats(''), { words: 0, characters: 0 });
  });
});

describe('rangeStats: a selection counts like the document', async () => {
  const { schema } = await import('../../editor/assets/js/schema.js');
  const { fromBlockAst } = await import('../../editor/assets/js/ast.js');
  const { rangeStats, docStats: stats } = await import('../../editor/assets/js/doc-stats.js');
  const blocks = [
    { type: 'paragraph', children: [{ type: 'text', value: 'one two three' }] },
    { type: 'code_block', lang: 'js', value: 'let a = b + c;' },
    { type: 'paragraph', children: [{ type: 'text', value: 'four' }] },
  ];
  const doc = fromBlockAst(blocks, schema, { title: 'Title here' });

  it('a selection over a paragraph and a code block never has more words than the document', () => {
    const total = stats({ title: 'Title here', blocks });
    const all = rangeStats(doc, 0, doc.content.size);
    assert.equal(all.words, total.words); // 6: code words left out
    assert.equal(all.characters, total.characters); // code characters counted
    assert.ok(all.words <= total.words);
  });

  it('part of one paragraph', () => {
    let start = 0;
    doc.descendants((n, pos) => { if (!start && n.isText && n.text === 'one two three') start = pos; });
    assert.deepEqual(rangeStats(doc, start, start + 7), { words: 2, characters: 7 });
  });
});
