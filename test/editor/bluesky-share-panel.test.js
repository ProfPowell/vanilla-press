import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

// The Publish panel's Bluesky choices and prompts in a real DOM (linkedom), with a stand-in API.
const win = parseHTML('<!doctype html><html><body></body></html>');
const GLOBALS = ['document', 'HTMLElement', 'Node', 'Event'];
const saved = {};
let mod;

before(async () => {
  for (const k of GLOBALS) { saved[k] = globalThis[k]; globalThis[k] = win[k]; }
  mod = await import('../../editor/assets/js/bluesky-share.js');
});
after(() => { for (const k of GLOBALS) globalThis[k] = saved[k]; });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const POST = { collection: 'posts', status: 'draft', title: 'Hello' };
const NOTE = { collection: 'notes', status: 'draft' };

function fakeApi({ shares = [], shareable = true, preview } = {}) {
  const calls = [];
  return {
    calls,
    getDocumentShares: async () => ({ shares }),
    previewShares: async (id, body) => {
      calls.push(body);
      if (preview) return preview(body);
      return { posts: [{ text: body.text || '', count: (body.text || '').length, card: { uri: 'https://x.test/hello/', title: 'Hello', description: 'About hello', image: null } }], warnings: [], omitted: { code: 0, table: 0, embed: 0 }, shareable };
    },
  };
}

function choose(root, kind) {
  const input = [...root.querySelectorAll('input[type=radio]')].find((i) => i.value === kind);
  input.checked = true;
  input.dispatchEvent(new win.Event('change', { bubbles: true }));
}

describe('who is offered the Bluesky choice', () => {
  it('a long public post with no share and Bluesky ready', async () => {
    assert.equal(await mod.offerShare({ api: fakeApi(), docId: 'd1', meta: POST, ready: true }), true);
  });
  it('not a short post, not when Bluesky is not ready, not when shared already, not when not shareable', async () => {
    assert.equal(await mod.offerShare({ api: fakeApi(), docId: 'd1', meta: NOTE, ready: true }), false);
    assert.equal(await mod.offerShare({ api: fakeApi(), docId: 'd1', meta: POST, ready: false }), false);
    assert.equal(await mod.offerShare({ api: fakeApi({ shares: [{ kind: 'card', status: 'sent' }] }), docId: 'd1', meta: POST, ready: true }), false);
    assert.equal(await mod.offerShare({ api: fakeApi({ shareable: false }), docId: 'd1', meta: POST, ready: true }), false);
  });
  it('a dropped share does not count', async () => {
    assert.equal(await mod.offerShare({ api: fakeApi({ shares: [{ kind: 'card', status: 'dropped' }] }), docId: 'd1', meta: POST, ready: true }), true);
  });
  it('a failing lookup shows nothing new', async () => {
    const api = fakeApi();
    api.previewShares = async () => { throw new Error('down'); };
    assert.equal(await mod.offerShare({ api, docId: 'd1', meta: POST, ready: true }), false);
  });
});

describe('Share to Bluesky: Nothing / Link card / Thread', () => {
  it('starts on Nothing and says when it is sent', () => {
    const choice = mod.createShareChoice({ api: fakeApi(), docId: 'd1', delayMs: 1 });
    const labels = [...choice.el.querySelectorAll('label')].map(text);
    assert.deepEqual(labels.slice(0, 3), ['Nothing', 'Link card', 'Thread']);
    assert.match(text(choice.el), /Share to Bluesky/);
    assert.match(text(choice.el), /Sent once the page is live\./);
    assert.deepEqual(choice.state(), { kind: 'none' });
  });

  it('Link card: an optional text with its count, and the card from the preview', async () => {
    const api = fakeApi();
    const choice = mod.createShareChoice({ api, docId: 'd1', access: 'public', delayMs: 1 });
    document.body.replaceChildren(choice.el);
    choose(choice.el, 'card');
    await wait(20);
    const box = choice.el.querySelector('textarea');
    assert.ok(box);
    assert.match(text(choice.el), /0 \/ 300/);
    box.value = 'New post';
    box.dispatchEvent(new win.Event('input', { bubbles: true }));
    await wait(20);
    assert.deepEqual(api.calls.at(-1), { kind: 'card', text: 'New post', access: 'public' });
    assert.match(text(choice.el), /8 \/ 300/);
    assert.match(text(choice.el), /Hello/);
    assert.match(text(choice.el), /About hello/);
    assert.deepEqual(choice.state(), { kind: 'card', text: 'New post' });
  });

  it('Thread: the post count and what is left out', async () => {
    const api = fakeApi({ preview: () => ({
      posts: [{ text: 'a', count: 1 }, { text: 'b', count: 1 }, { text: 'c', count: 1 }],
      warnings: [], omitted: { code: 1, table: 2, embed: 0 }, shareable: true,
    }) });
    const choice = mod.createShareChoice({ api, docId: 'd1', delayMs: 1 });
    document.body.replaceChildren(choice.el);
    choose(choice.el, 'thread');
    await wait(20);
    assert.equal(choice.el.querySelector('textarea').closest('[hidden]') !== null, true);
    assert.match(text(choice.el), /3 posts/);
    assert.match(text(choice.el), /Left out: 1 code block/);
    assert.match(text(choice.el), /Left out: 2 tables/);
    assert.deepEqual(choice.state(), { kind: 'thread' });
  });

  it('back to Nothing shares nothing', async () => {
    const choice = mod.createShareChoice({ api: fakeApi(), docId: 'd1', delayMs: 1 });
    choose(choice.el, 'thread');
    choose(choice.el, 'none');
    assert.deepEqual(choice.state(), { kind: 'none' });
  });
});

describe('prompts and status lines', () => {
  it('asks to publish anyway when Bluesky did not take a short post', () => {
    const ask = mod.failureAsk("it's down");
    assert.equal(ask.body, "Bluesky didn't take this post: it's down. Publish it on your site anyway? You can send it to Bluesky later.");
    assert.equal(ask.confirm, 'Publish anyway');
    assert.equal(ask.cancel, 'Stop');
  });

  it('a blueskyNotEdited update says the post stays as first sent', () => {
    assert.equal(mod.NOT_EDITED_LINE, 'Updated. The Bluesky post stays as first sent.');
  });

  it('Unpublish of a post with sent posts adds a ticked box', () => {
    const box = mod.deleteChoice();
    const input = box.el.querySelector('input[type=checkbox]');
    assert.match(text(box.el), /Also delete it from Bluesky/);
    assert.equal(input.checked, true);
    assert.equal(box.checked(), true);
    input.checked = false;
    assert.equal(box.checked(), false);
  });

  it('Update that makes a shared post non-public asks whether to delete its Bluesky posts too', () => {
    const sentCard = [{ kind: 'card', status: 'sent' }];
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: sentCard, shareable: false }), true);
    assert.equal(mod.asksDeleteOnUpdate({ meta: { ...POST, access: 'friends' }, shares: [{ kind: 'thread', status: 'sent' }] }), true);
    // Public, nothing sent, or a short post: Update asks nothing.
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: sentCard, shareable: true }), false);
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: sentCard }), false);
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: [{ kind: 'card', status: 'reserved' }], shareable: false }), false);
    assert.equal(mod.asksDeleteOnUpdate({ meta: NOTE, shares: [{ kind: 'short', status: 'sent' }], shareable: false }), false);
    // Its record was deleted already (kept on Bluesky at an earlier Update): asked once, not again.
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: [{ kind: 'card', status: 'sent', docStatus: 'deleted' }], shareable: false }), false);
    assert.equal(mod.asksDeleteOnUpdate({ meta: POST, shares: [{ kind: 'card', status: 'sent', docStatus: 'linked' }], shareable: false }), true);
    // The same box as Unpublish, ticked: delete is the default.
    const { ask, box } = mod.updateDeleteAsk('Hello');
    assert.equal(ask.heading, 'Update "Hello"?');
    assert.equal(ask.confirm, 'Update');
    assert.equal(ask.extra, box.el);
    assert.match(text(box.el), /Also delete it from Bluesky/);
    assert.equal(box.checked(), true);
    assert.equal(mod.NOT_DELETED_UPDATE_LINE, "Updated. Some Bluesky posts couldn't be deleted.");
  });

  it('only sent posts count as "has sent posts"', () => {
    assert.equal(mod.hasSent([{ kind: 'short', status: 'sent' }]), true);
    assert.equal(mod.hasSent([{ kind: 'short', status: 'failed' }, { kind: 'card', status: 'dropped' }]), false);
    assert.equal(mod.hasSent([]), false);
  });

  it('what Publish and Update send for a short post', () => {
    assert.deepEqual(mod.publishShare({ short: true, label: 'Publish and post to Bluesky' }), { kind: 'short' });
    assert.equal(mod.publishShare({ short: true, label: 'Publish' }), null);
    assert.deepEqual(mod.updateShare({ meta: NOTE, shares: [{ kind: 'short', status: 'sent' }] }), { kind: 'short' });
    assert.equal(mod.updateShare({ meta: NOTE, shares: [] }), null);
    assert.equal(mod.updateShare({ meta: POST, shares: [{ kind: 'card', status: 'sent' }] }), null);
  });
});

describe('Bluesky refusals by action', () => {
  const refusal = { status: 409, data: { error: 'bluesky', message: 'Down.' } };
  it('only a Publish of a short post asks to publish anyway, once', () => {
    const short = { kind: 'short' };
    assert.equal(mod.asksPublishAnyway({ action: 'publish', err: refusal, share: short }), true);
    assert.equal(mod.asksPublishAnyway({ action: 'update', err: refusal, share: short }), false);
    assert.equal(mod.asksPublishAnyway({ action: 'publish', err: refusal, share: { kind: 'short', later: true } }), false);
    assert.equal(mod.asksPublishAnyway({ action: 'publish', err: { status: 409, data: {} }, share: short }), false);
  });

  it('an Update that Bluesky refused says so on a status line', () => {
    assert.equal(mod.updateRefusedLine('Down.'), "Not updated. Bluesky didn't take the edit: Down.");
    assert.equal(mod.updateRefusedLine('Down'), "Not updated. Bluesky didn't take the edit: Down.");
  });

  it('an Unpublish that could not delete everything says so', () => {
    assert.equal(mod.NOT_DELETED_LINE, "Unpublished. Some Bluesky posts couldn't be deleted.");
  });
});

