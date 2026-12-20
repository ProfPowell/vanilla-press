import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSyndication, writeSyndication, entriesFor, rebuildEntries, SYNDICATION_PATH } from '../../src/bluesky/syndication.js';

const DID = 'did:plc:testdid1234567890abcdef';
const uri = (r) => `at://${DID}/app.bsky.feed.post/${r}`;

describe('bluesky syndication file', () => {
  it('writeSyndication sorts, formats and reports change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vp-synd-'));
    try {
      assert.equal(SYNDICATION_PATH, 'data/syndication.json');
      assert.deepEqual(readSyndication(dir), []);
      const entries = [
        { page: '/notes/b/', part: 2, uri: uri('b2') },
        { uri: uri('c1'), page: '/notes/c/', part: 1 },
        { uri: uri('b1'), page: '/notes/b/', part: 1 },
        { uri: uri('a1'), page: '/notes/a/', part: 1 },
      ];
      assert.equal(writeSyndication(dir, entries), true);
      const raw = readFileSync(join(dir, SYNDICATION_PATH), 'utf8');
      assert.ok(raw.endsWith('}\n'));
      const want = {
        bluesky: [
          { uri: uri('a1'), page: '/notes/a/', part: 1 },
          { uri: uri('b1'), page: '/notes/b/', part: 1 },
          { uri: uri('b2'), page: '/notes/b/', part: 2 },
          { uri: uri('c1'), page: '/notes/c/', part: 1 },
        ],
      };
      assert.equal(raw, `${JSON.stringify(want, null, 2)}\n`);
      assert.deepEqual(readSyndication(dir), want.bluesky);
      assert.equal(writeSyndication(dir, [...entries].reverse()), false);
      assert.equal(writeSyndication(dir, entries.slice(1)), true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps other services in the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vp-synd-'));
    try {
      mkdirSync(join(dir, 'data'));
      writeFileSync(join(dir, SYNDICATION_PATH), JSON.stringify({ mastodon: [{ x: 1 }], bluesky: [] }));
      writeSyndication(dir, [{ uri: uri('a'), page: '/notes/a/', part: 1 }]);
      const data = JSON.parse(readFileSync(join(dir, SYNDICATION_PATH), 'utf8'));
      assert.deepEqual(data.mastodon, [{ x: 1 }]);
      assert.equal(data.bluesky.length, 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('entriesFor lists every post with a uri, reserved or sent, numbered by position', () => {
    const share = {
      posts: [
        { text: 'a', rkey: 'r1', uri: uri('r1'), cid: 'c1' },
        { text: 'b', rkey: 'r2', uri: null, cid: null },
        { text: 'c', rkey: 'r3', uri: uri('r3'), cid: null },
      ],
    };
    assert.deepEqual(entriesFor(share, '/notes/x/'), [
      { uri: uri('r1'), page: '/notes/x/', part: 1 },
      { uri: uri('r3'), page: '/notes/x/', part: 3 },
    ]);
  });

  it('rebuildEntries keeps others\' entries and lists what each share should', () => {
    const p = (r, cid = null) => ({ uri: uri(r), cid });
    const shares = [
      { docId: 'card', kind: 'card', status: 'reserved', posts: [p('c1')] },
      { docId: 'draft', kind: 'card', status: 'reserved', posts: [p('d1')] },
      { docId: 'note', kind: 'short', status: 'failed', posts: [p('n1')] },
      { docId: 'sent', kind: 'short', status: 'sent', posts: [p('s1', 'cid')] },
      { docId: 'gone', kind: 'thread', status: 'deleted', posts: [p('g1')] },
      { docId: 'half', kind: 'thread', status: 'dropped', posts: [p('h1', 'cid'), p('h2')] },
    ];
    const pages = {
      card: { page: '/posts/card/', published: true }, draft: { page: '/posts/draft/', published: false },
      note: { page: '/notes/n/', published: true }, sent: { page: '/notes/s/', published: false },
      gone: { page: '/posts/gone/', published: true }, half: { page: '/posts/half/', published: true },
    };
    const current = [{ uri: 'at://did:plc:else/app.bsky.feed.post/x', page: '/notes/old/', part: 1 }, { uri: uri('g1'), page: '/posts/gone/', part: 1 }];
    assert.deepEqual(rebuildEntries(current, shares, (id) => pages[id]), [
      current[0],
      { uri: uri('c1'), page: '/posts/card/', part: 1 },
      { uri: uri('s1'), page: '/notes/s/', part: 1 },
      { uri: uri('h1'), page: '/posts/half/', part: 1 },
    ]);
  });
});
