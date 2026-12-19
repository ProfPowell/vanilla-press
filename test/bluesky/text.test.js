import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { graphemeCount, findFacets, splitPost } from '../../src/bluesky/text.js';

describe('bluesky text tools', () => {
  it('graphemeCount counts what a reader sees', () => {
    assert.equal(graphemeCount('héllo'), 5);
    assert.equal(graphemeCount('👩‍👩‍👧'), 1);
  });

  it('facets: links, mentions and tags with byte offsets', () => {
    const f = findFacets('Hi @alice.bsky.social see https://example.com/x. #css');
    assert.deepEqual(f.map((x) => [x.kind, x.value]), [['mention', 'alice.bsky.social'], ['link', 'https://example.com/x'], ['tag', 'css']]);
    assert.deepEqual(f[1].index, { byteStart: 26, byteEnd: 47 });
  });

  it('facets: bare www gets https, all-digit tags and dotless mentions are ignored', () => {
    const f = findFacets('see www.example.com/a, #123 @bob #ok_1 (https://e.com/p).');
    assert.deepEqual(f.map((x) => [x.kind, x.value]), [['link', 'https://www.example.com/a'], ['tag', 'ok_1'], ['link', 'https://e.com/p']]);
  });

  it('facets and limits with multi-byte text', () => {
    const f = findFacets('😀 é #tag');
    assert.deepEqual(f[0].index, { byteStart: 8, byteEnd: 12 });
    const parts = splitPost('日本語のテキスト。'.repeat(60));
    assert.ok(parts.length > 1);
    for (const p of parts) assert.ok(graphemeCount(p) <= 300);
  });

  it('one part needs no counter', () => assert.deepEqual(splitPost('short'), ['short']));

  it('splits at paragraphs, then sentences, then spaces, and numbers the parts', () => {
    const para = 'Sentence one is here. '.repeat(10).trim();
    const parts = splitPost(`${para}\n\n${para}`);
    assert.equal(parts.length, 2);
    assert.ok(parts[0].endsWith(' 1/2'));
    assert.ok(parts[1].startsWith('Sentence one'));
  });

  it('never splits inside a link, mention or tag', () => {
    const url = `https://example.com/${'a'.repeat(80)}`;
    const parts = splitPost(`${'word '.repeat(52)}${url} end`);
    assert.ok(parts.some((p) => p.includes(url)));
  });

  it('a line of --- forces a break and is not sent', () => {
    assert.deepEqual(splitPost('first\n---\nsecond'), ['first 1/2', 'second 2/2']);
  });

  it('a single word longer than the limit is cut at the limit', () => {
    const parts = splitPost('x'.repeat(700));
    assert.ok(parts.length >= 3);
    for (const p of parts) assert.ok(graphemeCount(p) <= 300);
  });

  it('the counter is inside the limit and grows with ten or more parts', () => {
    const parts = splitPost('x'.repeat(300 * 10));
    assert.ok(parts.length >= 10);
    parts.forEach((p, i) => {
      assert.ok(p.endsWith(` ${i + 1}/${parts.length}`));
      assert.ok(graphemeCount(p) <= 300);
    });
  });
});
