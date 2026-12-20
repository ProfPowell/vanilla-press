import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readSyndication, writeSyndication, entriesFor, rebuildEntries, SYNDICATION_PATH, readStandard, publicationUriFor, rebuildDocuments } from '../../src/bluesky/syndication.js';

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

const docUri = (r) => `at://${DID}/site.standard.document/${r}`;
const pubUri = `at://${DID}/site.standard.publication/3kpubpubpubpu`;

describe('standard.site syndication', () => {
  const withDir = (fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'vp-synd-'));
    try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };

  it('publicationUriFor reuses the file\'s publication', () => {
    withDir((dir) => {
      writeSyndication(dir, [], { publication: pubUri, documents: [{ page: '/posts/a/', uri: docUri('a') }] });
      assert.equal(publicationUriFor(dir, DID), pubUri);
      assert.deepEqual(readStandard(dir), { publication: pubUri, documents: [{ page: '/posts/a/', uri: docUri('a') }] });
    });
  });

  it('publicationUriFor picks a new one when the file has none', () => {
    withDir((dir) => {
      assert.deepEqual(readStandard(dir), { publication: null, documents: [] });
      const a = publicationUriFor(dir, DID);
      assert.match(a, new RegExp(`^at://${DID}/site\\.standard\\.publication/[2-7a-z]{13}$`));
      assert.equal(existsSync(join(dir, SYNDICATION_PATH)), false);
    });
  });

  const share = (o) => ({ docId: 'd1', kind: 'card', status: 'reserved', docRkey: 'k1', docStatus: 'reserved', ...o });
  const pageOf = (published = true) => (id) => (id === 'gone' ? null : { page: `/posts/${id}/`, published });

  it('rebuildDocuments lists a reserved card for a published public page', () => {
    const other = { page: '/posts/else/', uri: docUri('else') };
    const out = rebuildDocuments([other], [share({}), share({ docId: 'd2', docRkey: 'k2', kind: 'thread', status: 'sent', docStatus: 'linked' })], pageOf(), DID);
    assert.deepEqual(out, [other, { page: '/posts/d1/', uri: docUri('k1') }, { page: '/posts/d2/', uri: docUri('k2') }]);
  });

  it('rebuildDocuments drops a dropped share and a non-public page', () => {
    const cur = [{ page: '/posts/d1/', uri: docUri('k1') }, { page: '/posts/d2/', uri: docUri('k2') }, { page: '/posts/d3/', uri: docUri('k3') }, { page: '/posts/d4/', uri: docUri('k4') }];
    const shares = [
      share({ status: 'dropped' }),
      share({ docId: 'd2', docRkey: 'k2' }),
      share({ docId: 'd3', docRkey: 'k3', docStatus: 'deleted' }),
      share({ docId: 'd4', docRkey: 'k4', kind: 'short', docStatus: 'none' }),
    ];
    assert.deepEqual(rebuildDocuments(cur, shares, pageOf(false), DID), []);
    assert.deepEqual(rebuildDocuments([], [share({ docRkey: null, docStatus: 'none' })], pageOf(), DID), []);
  });

  it('writeSyndication writes standard with publication and documents, sorted', () => {
    withDir((dir) => {
      writeSyndication(dir, [], { publication: pubUri, documents: [{ page: '/posts/b/', uri: docUri('b') }, { page: '/posts/a/', uri: docUri('a') }] });
      const raw = readFileSync(join(dir, SYNDICATION_PATH), 'utf8');
      assert.ok(raw.endsWith('}\n'));
      assert.deepEqual(JSON.parse(raw).standard, {
        publication: pubUri,
        documents: [{ page: '/posts/a/', uri: docUri('a') }, { page: '/posts/b/', uri: docUri('b') }],
      });
      // Nothing listed and no publication: no key. A publication already in the file stays.
      writeSyndication(dir, [], { publication: null, documents: [] });
      assert.deepEqual(JSON.parse(readFileSync(join(dir, SYNDICATION_PATH), 'utf8')).standard, { publication: pubUri, documents: [] });
    });
    withDir((dir) => {
      writeSyndication(dir, [], { publication: pubUri, documents: [] });
      assert.equal(readStandard(dir).publication, pubUri);
    });
    withDir((dir) => {
      writeSyndication(dir, [], { publication: null, documents: [] });
      assert.equal('standard' in JSON.parse(readFileSync(join(dir, SYNDICATION_PATH), 'utf8')), false);
    });
  });

  it('rebuildDocuments lists each document under its own share\'s did', () => {
    const did2 = 'did:plc:otheraccount1234567890ab';
    const mk = (d, r) => [{ uri: `at://${d}/app.bsky.feed.post/${r}`, cid: null }];
    const shares = [
      share({ docId: 'd1', docRkey: 'k1', posts: mk(DID, 'p1') }),
      share({ docId: 'd2', docRkey: 'k2', posts: mk(did2, 'p2') }),
    ];
    const out = rebuildDocuments([], shares, pageOf(), 'did:plc:fallback');
    assert.deepEqual(out, [
      { page: '/posts/d1/', uri: docUri('k1') },
      { page: '/posts/d2/', uri: `at://${did2}/site.standard.document/k2` },
    ]);
    // The same shares again: nothing is duplicated.
    assert.deepEqual(rebuildDocuments(out, shares, pageOf(), 'did:plc:fallback'), out);
  });

  it('other keys in the file are kept', () => {
    withDir((dir) => {
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, SYNDICATION_PATH), `${JSON.stringify({ mastodon: [1], standard: { publication: pubUri, documents: [] } })}\n`);
      writeSyndication(dir, [], { publication: 'at://other/x/y', documents: [{ page: '/p/', uri: docUri('p') }] });
      const data = JSON.parse(readFileSync(join(dir, SYNDICATION_PATH), 'utf8'));
      assert.deepEqual(data.mastodon, [1]);
      assert.equal(data.standard.publication, pubUri);
      assert.equal(data.standard.documents.length, 1);
    });
  });
});
