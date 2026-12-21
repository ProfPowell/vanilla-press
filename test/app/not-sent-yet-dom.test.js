import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';

// The "Not sent yet" list on the site page in a real DOM (linkedom), with fetch stubbed. Nothing touches the network.
const page = readFileSync(new URL('../../app/site.html', import.meta.url), 'utf8');
const win = parseHTML(page.replace(/<script[^>]*><\/script>/g, ''));
const GLOBALS = ['window', 'document', 'HTMLElement', 'Event'];
const saved = {};
let initNotSentYet, calls, responders, shares, list;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const $ = (id) => win.document.getElementById(id);
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const base = '/api/sites/my%20site/shares';
const click = (el) => el.dispatchEvent(new win.Event('click', { bubbles: true }));
const row = (id, kind, title, error) => ({ id, docId: `d_${id}`, kind, status: 'failed', error, title });

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = k === 'window' ? win : win[k] ?? globalThis[k]; }
  saved.fetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const path = String(url);
    calls.push(`${method} ${path.replace(base, '')}`);
    const r = responders[`${method} ${path.replace(base, '')}`];
    if (r) return r();
    if (method === 'GET' && path === `${base}/pending`) return Response.json({ shares });
    return Response.json({ share: {} });
  };
  ({ initNotSentYet } = await import('../../app/assets/js/not-sent-yet.js'));
});
after(() => {
  for (const k of GLOBALS) globalThis[k] = saved[k];
  globalThis.fetch = saved.fetch;
});

beforeEach(async () => {
  calls = [];
  responders = {};
  shares = [row('s1', 'short', 'n-20261219-120000', 'Bluesky is down'), row('s2', 'card', 'Hello', 'Sign-in failed'), row('s3', 'thread', 'Long one', 'Timed out')];
  const old = $('not-sent');
  old.replaceWith(old.cloneNode(true));
  list = initNotSentYet({ siteId: 'my site', root: $('not-sent') });
  await list.refresh();
  await settle();
});

describe('Not sent yet', () => {
  it('lists each share with its title, kind and error, and Send and Drop', () => {
    const rows = [...$('not-sent').querySelectorAll('li')];
    assert.equal(rows.length, 3);
    assert.match(text(rows[0]), /n-20261219-120000/);
    assert.match(text(rows[0]), /Short post/);
    assert.match(text(rows[0]), /Bluesky is down/);
    assert.match(text(rows[1]), /Link card/);
    assert.match(text(rows[2]), /Thread/);
    assert.deepEqual([...rows[0].querySelectorAll('button')].map(text), ['Send', 'Drop']);
    assert.match(text($('not-sent')), /Not sent yet/);
    assert.equal($('not-sent').hidden, false);
  });

  it('is hidden when there is nothing to send', async () => {
    shares = [];
    await list.refresh();
    assert.equal($('not-sent').hidden, true);
  });

  it('Send posts to the share, then the list is read again', async () => {
    shares = [row('s1', 'short', 'A', 'x')];
    await list.refresh();
    calls = [];
    shares = [];
    click($('not-sent').querySelector('button'));
    await settle();
    assert.deepEqual(calls, ['POST /s1/send', 'GET /pending']);
    assert.equal($('not-sent').hidden, true);
  });

  it('Drop posts to drop, then the list is read again', async () => {
    calls = [];
    shares = shares.slice(1);
    click($('not-sent').querySelectorAll('li')[0].querySelectorAll('button')[1]);
    await settle();
    assert.deepEqual(calls, ['POST /s1/drop', 'GET /pending']);
    assert.equal($('not-sent').querySelectorAll('li').length, 2);
  });

  it('a failed Send shows the route text next to that row', async () => {
    responders['POST /s1/send'] = () => Response.json({ error: 'bluesky', message: 'Still down', shareId: 's1' }, { status: 409 });
    click($('not-sent').querySelector('button'));
    await settle();
    const first = $('not-sent').querySelector('li');
    assert.match(text(first), /Still down/);
    assert.equal($('not-sent').querySelectorAll('li').length, 3);
  });

  it('a sent share missing its article record says so, with Retry only', async () => {
    shares = [{ id: 's4', docId: 'd_s4', kind: 'card', status: 'sent', docStatus: 'failed', error: 'Bluesky was down', title: 'Hello' }];
    await list.refresh();
    const [only] = $('not-sent').querySelectorAll('li');
    assert.match(text(only), /Article record missing/);
    assert.match(text(only), /Bluesky was down/);
    assert.deepEqual([...only.querySelectorAll('button')].map(text), ['Retry']);
    calls = [];
    shares = [];
    click(only.querySelector('button'));
    await settle();
    assert.deepEqual(calls, ['POST /s4/retry-article', 'GET /pending']);
    assert.equal($('not-sent').hidden, true);
  });

  it('a failed Retry shows why next to that row', async () => {
    shares = [{ id: 's4', docId: 'd_s4', kind: 'card', status: 'sent', docStatus: 'failed', error: 'x', title: 'Hello' }];
    await list.refresh();
    responders['POST /s4/retry-article'] = () => Response.json({ error: 'bluesky', message: 'Still down', share: {} }, { status: 409 });
    click($('not-sent').querySelector('button'));
    await settle();
    assert.match(text($('not-sent').querySelector('li')), /Still down/);
  });

  it('a Drop that stands but could not update the site says so after the list reloads', async () => {
    shares = [row('s1', 'card', 'Hello', 'x')];
    await list.refresh();
    responders['POST /s1/drop'] = () => Response.json({ error: 'push refused', share: { id: 's1', status: 'dropped' } }, { status: 502 });
    shares = [];
    click($('not-sent').querySelectorAll('button')[1]);
    await settle();
    assert.equal($('not-sent').querySelectorAll('li').length, 0);
    assert.equal($('not-sent').hidden, false);
    assert.match(text($('not-sent')), /Dropped, but the site wasn't updated: push refused\. Publish or Update any post to retry\./);
  });

  it('a row error is forgotten once its share leaves the list', async () => {
    responders['POST /s2/drop'] = () => Response.json({ error: 'Refused once' }, { status: 409 });
    click($('not-sent').querySelectorAll('li')[1].querySelectorAll('button')[1]);
    await settle();
    assert.match(text($('not-sent').querySelectorAll('li')[1]), /Refused once/);
    const s2 = shares[1];
    shares = [shares[0], shares[2]];
    await list.refresh();
    shares = [shares[0], { ...s2, error: null }, shares[1]];
    await list.refresh();
    assert.doesNotMatch(text($('not-sent')), /Refused once/);
  });

  it('a refused Drop shows its error', async () => {
    responders['POST /s2/drop'] = () => Response.json({ error: 'This was sent to Bluesky already.' }, { status: 409 });
    click($('not-sent').querySelectorAll('li')[1].querySelectorAll('button')[1]);
    await settle();
    assert.match(text($('not-sent').querySelectorAll('li')[1]), /This was sent to Bluesky already\./);
  });
});
