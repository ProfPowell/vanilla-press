import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  siteFromSearch, apiBase, displayMediaUrl, storedMediaUrl, backupOutcome, publishFailure,
  keepPollingBackup, createLiveTracker, primaryAction, backLink, docNoun, moreMenuItems, confirmText, actionPendingText, afterAction, heldOnLoad, heldAfterSave, restrictedDoneText,
  saveErrorMessage, takeOverAsk, withTakeOver, TAKE_OVER_DECLINED,
} from '../../editor/assets/js/site-context.js';

describe('editor site context', () => {
  it('reads ?site= from the query string', () => {
    assert.equal(siteFromSearch('?site=my-blog'), 'my-blog');
    assert.equal(siteFromSearch('?x=1&site=a%2Fb'), 'a/b');
    assert.equal(siteFromSearch(''), null);
    assert.equal(siteFromSearch('?site='), null);
  });

  it('api base is per-site with ?site=, else /api', () => {
    assert.equal(apiBase(null), '/api');
    assert.equal(apiBase('my-blog'), '/api/sites/my-blog');
    assert.equal(apiBase('a/b c'), '/api/sites/a%2Fb%20c');
  });

  it('maps stored /media/ urls to the per-site media route for display only', () => {
    assert.equal(displayMediaUrl('/media/pic.png', 'blog'), '/sites/blog/media/pic.png');
    assert.equal(displayMediaUrl('/media/pic.png', null), '/media/pic.png');
    assert.equal(displayMediaUrl('https://x.test/media/p.png', 'blog'), 'https://x.test/media/p.png');
    assert.equal(displayMediaUrl('', 'blog'), '');
    assert.equal(storedMediaUrl('/sites/blog/media/pic.png', 'blog'), '/media/pic.png');
    assert.equal(storedMediaUrl('/sites/other/media/pic.png', 'blog'), '/sites/other/media/pic.png');
    assert.equal(storedMediaUrl('/media/pic.png', null), '/media/pic.png');
    const round = storedMediaUrl(displayMediaUrl('/media/a b.png', 'x y'), 'x y');
    assert.equal(round, '/media/a b.png');
  });

  it('backupOutcome: backed up once lastPushAt is newer than the save and nothing is pending', () => {
    const savedAt = Date.parse('2026-11-02T10:00:00Z');
    assert.equal(backupOutcome({ pending: 1, lastPushAt: null, connected: true, error: null }, savedAt), 'waiting');
    assert.equal(backupOutcome({ pending: 0, lastPushAt: '2026-11-02T09:59:00Z', connected: true, error: null }, savedAt), 'waiting');
    assert.equal(backupOutcome({ pending: 0, lastPushAt: '2026-11-02T10:00:31Z', connected: true, error: null }, savedAt), 'backed-up');
    assert.equal(backupOutcome({ pending: 1, lastPushAt: '2026-11-02T10:00:31Z', connected: true, error: null }, savedAt), 'waiting');
    assert.equal(backupOutcome({ pending: 1, lastPushAt: null, connected: false, error: null }, savedAt), 'not-connected');
    assert.equal(backupOutcome({ pending: 1, lastPushAt: null, connected: true, error: 'push failed' }, savedAt), 'error');
  });

  it('publishFailure: a failed push after the change was applied reloads and says so', () => {
    const conflict = { status: 409, data: { files: ['content/posts/a.json'] } };
    assert.deepEqual(publishFailure(conflict, 'unpublish'), {
      message: "Unpublished on this computer, but couldn't push: GitHub has changes that conflict with yours",
      files: ['content/posts/a.json'], reload: true, poll: false,
    });
    assert.equal(publishFailure(conflict, 'publish').message,
      "Published on this computer, but couldn't push: GitHub has changes that conflict with yours");
    // The server's own text (with its next step) is kept, e.g. GitStashConflictError's.
    const stash = { status: 409, data: { error: 'GitHub has changes to files you are editing outside Vanilla Press: README.md. Commit or discard your changes to those files, then publish again.', files: ['README.md'] } };
    assert.equal(publishFailure(stash, 'publish').message,
      `Published on this computer, but couldn't push: ${stash.data.error}`);
    const gone = { status: 502, message: 'remote unreachable', data: { error: 'remote unreachable' } };
    assert.deepEqual(publishFailure(gone, 'publish'), {
      message: "Published on this computer, but couldn't push: remote unreachable", reload: true, poll: false,
    });
  });

  it('publishFailure: nothing applied (build failed, preflight 409, other) does not reload', () => {
    assert.deepEqual(publishFailure({ status: 422, data: { error: 'Build failed', log: 'boom' } }, 'publish'), {
      message: 'Build failed', log: 'boom', reload: false, poll: false,
    });
    assert.deepEqual(publishFailure({ status: 409, message: 'Changed on disk', data: { error: 'Changed on disk' } }, 'unpublish'), {
      message: 'Changed on disk', reload: false, poll: false,
    });
    assert.deepEqual(publishFailure({ status: 500, message: 'oops', data: {} }, 'publish'), {
      message: 'oops', reload: false, poll: false,
    });
    assert.equal(publishFailure({ message: '' }, 'publish').message, 'Publish failed');
    assert.equal(publishFailure({ message: '' }, 'update').message, 'Update failed');
  });

  it('backupOutcome: a backup is only ever backed up (it never changes the live site)', () => {
    const savedAt = Date.parse('2026-11-02T10:00:00Z');
    const pushed = { pending: 0, lastPushAt: '2026-11-02T10:00:31Z', connected: true, error: null };
    assert.equal(backupOutcome({ ...pushed, lastPushKind: 'draft' }, savedAt), 'backed-up');
    assert.equal(backupOutcome({ ...pushed, lastPushKind: 'publish' }, savedAt), 'backed-up');
  });

  it('publishFailure: a failed Update push says Updated on this computer', () => {
    assert.deepEqual(publishFailure({ status: 502, data: { error: 'remote unreachable' } }, 'update'), {
      message: "Updated on this computer, but couldn't push: remote unreachable", reload: true, poll: false,
    });
    assert.deepEqual(publishFailure({ status: 409, data: { files: ['content/posts/a.json'] } }, 'update'), {
      message: "Updated on this computer, but couldn't push: GitHub has changes that conflict with yours",
      files: ['content/posts/a.json'], reload: true, poll: false,
    });
    assert.deepEqual(publishFailure({ status: 422, data: { error: 'Build failed', log: 'x' } }, 'update'), {
      message: 'Build failed', log: 'x', reload: false, poll: false,
    });
  });

  it('primaryAction: Publish, Live (disabled), Update live page', () => {
    assert.deepEqual(primaryAction({ status: 'draft' }, 'draft'), { text: 'Publish', action: 'publish', disabled: false });
    assert.deepEqual(primaryAction({ status: 'archived' }), { text: 'Publish', action: 'publish', disabled: false });
    assert.deepEqual(primaryAction({ status: 'published' }, 'live'), { text: 'Live ✓', action: null, disabled: true });
    assert.deepEqual(primaryAction({ status: 'published' }, 'live-changed'), { text: 'Update live page', action: 'update', disabled: false });
    assert.deepEqual(primaryAction({ status: 'published' }), { text: 'Update live page', action: 'update', disabled: false });
  });

  it('backLink: names its list and carries the collection', () => {
    assert.deepEqual(backLink({ collection: 'pages' }, {}, 'my site'), { text: 'Pages', href: '/app/site.html?site=my%20site&collection=pages' });
    assert.equal(backLink({ collection: 'notes' }, {}, 's').text, 'Notes');
    assert.equal(backLink({ collection: 'posts' }, {}, 's').text, 'Posts');
    assert.equal(backLink({}, {}, 's').text, 'Posts');
    assert.equal(backLink({ collection: 'notes' }, { notes: { label: 'Microblog' } }, 's').text, 'Microblog');
    const recipes = backLink({ collection: 'recipes' }, { pages: {} }, 's');
    assert.equal(recipes.text, 'Recipes');
    assert.ok(recipes.href.endsWith('&collection=recipes'));
  });

  const ids = (items) => items.map((i) => i.id);
  const byId = (items, id) => items.find((i) => i.id === id);

  const shape = (items) => items.map((i) => (i.separator ? '—' : i.heading || i.text));

  it('moreMenuItems: a live page, grouped', () => {
    const items = moreMenuItems({ status: 'published' }, { siteMode: true, liveUrl: 'https://x.test/a/', noun: 'page' });
    assert.deepEqual(shape(items), ['View live page', 'Copy link', '—', 'Unpublish…', 'Delete page…', '—', 'Developer', 'Export JSON', 'Block tree']);
    assert.deepEqual(ids(items).filter(Boolean), ['live', 'copy', 'unpublish', 'delete', 'export', 'ast']);
    assert.equal(byId(items, 'delete').disabled, true);
    assert.equal(byId(items, 'delete').title, 'Unpublish it first');
    assert.equal(byId(items, 'delete').danger, true);
    assert.equal(byId(items, 'unpublish').danger, true);
  });

  it('moreMenuItems: a live, unchanged page offers Update live page anyway after Copy link', () => {
    const items = moreMenuItems({ status: 'published' }, { siteMode: true, liveUrl: 'https://x.test/a/', noun: 'page', live: 'live' });
    assert.deepEqual(ids(items).filter(Boolean).slice(0, 3), ['live', 'copy', 'update-anyway']);
    assert.equal(byId(items, 'update-anyway').text, 'Update live page anyway');
    assert.equal(items.findIndex((i) => i.separator), 3);
  });

  it('moreMenuItems: no Update anyway for a changed page, a draft, or vp serve', () => {
    const has = (meta, ctx) => ids(moreMenuItems(meta, { liveUrl: 'https://x.test/', ...ctx })).includes('update-anyway');
    assert.equal(has({ status: 'published' }, { siteMode: true, live: 'live-changed' }), false);
    assert.equal(has({ status: 'published' }, { siteMode: true }), false);
    assert.equal(has({ status: 'draft' }, { siteMode: true, live: 'draft' }), false);
    assert.equal(has({ status: 'draft' }, { siteMode: true, live: 'live' }), false);
    assert.equal(has({ status: 'published' }, { siteMode: false, live: 'live' }), false);
  });

  it('moreMenuItems: a draft has no View, Copy or Unpublish', () => {
    const items = moreMenuItems({ status: 'draft' }, { siteMode: true, liveUrl: null, noun: 'note' });
    assert.deepEqual(shape(items), ['Delete note…', '—', 'Developer', 'Export JSON', 'Block tree']);
    assert.notEqual(byId(items, 'delete').disabled, true);
  });

  it('moreMenuItems: fixture mode keeps Unpublish in the meta panel', () => {
    const items = moreMenuItems({ status: 'published' }, { siteMode: false, liveUrl: null });
    assert.deepEqual(shape(items), ['Delete post…', '—', 'Developer', 'Export JSON', 'Block tree']);
    assert.equal(byId(items, 'delete').disabled, true);
  });

  it('moreMenuItems: View and Copy need a live url', () => {
    assert.ok(!ids(moreMenuItems({ status: 'published' }, { siteMode: true, liveUrl: null })).includes('copy'));
    assert.ok(ids(moreMenuItems({ status: 'draft' }, { siteMode: true, liveUrl: 'https://x.test/' })).includes('live'));
  });

  it('docNoun: page, note, post; a configured singular wins', () => {
    assert.equal(docNoun({ collection: 'pages' }), 'page');
    assert.equal(docNoun({ collection: 'notes' }), 'note');
    assert.equal(docNoun({ collection: 'posts' }), 'post');
    assert.equal(docNoun({ collection: 'recipes' }), 'post');
    assert.equal(docNoun({}), 'post');
    assert.equal(docNoun({ collection: 'recipes' }, { recipes: { singular: 'recipe' } }), 'recipe');
    assert.equal(docNoun({ collection: 'pages' }, { pages: { singular: 'sheet' } }), 'sheet');
  });

  it('confirmText uses the noun', () => {
    const c = confirmText('delete', { title: 'About', liveUrl: null, noun: 'page' });
    assert.equal(c.confirm, 'Delete page');
    assert.match(c.body, /removes the page/);
    assert.doesNotMatch(c.body, /post/);
    assert.match(confirmText('unpublish', { title: 'About', liveUrl: null, noun: 'page' }).body, /The page stays here/);
    assert.equal(confirmText('delete', { title: '', liveUrl: null, short: true, noun: 'note' }).confirm, 'Delete note');
  });

  it('confirmation for unpublish names the live url', () => {
    assert.deepEqual(confirmText('unpublish', { title: 'Hello', liveUrl: 'https://x.test/hello/' }), {
      heading: 'Unpublish "Hello"?',
      body: 'https://x.test/hello/ stops working once the site rebuilds. The post stays here as a draft.',
      confirm: 'Unpublish',
    });
  });

  it('confirmation for unpublish without a url says the live page', () => {
    assert.equal(confirmText('unpublish', { title: 'Hello', liveUrl: null }).body,
      'The live page stops working once the site rebuilds. The post stays here as a draft.');
  });

  it('a short post (no title) is named as one', () => {
    assert.equal(confirmText('unpublish', { title: '', liveUrl: null, short: true }).heading, 'Unpublish this short post?');
    assert.equal(confirmText('delete', { title: '', liveUrl: null, short: true }).heading, 'Delete this short post?');
  });

  it('confirmation for delete explains what is lost', () => {
    assert.deepEqual(confirmText('delete', { title: 'Hello', liveUrl: null }), {
      heading: 'Delete "Hello"?',
      body: 'This removes the post and its page file. It can be recovered only from git history.',
      confirm: 'Delete post',
    });
  });

  it('actionPendingText names the running action', () => {
    assert.equal(actionPendingText('publish'), 'Publishing…');
    assert.equal(actionPendingText('update'), 'Updating…');
    assert.equal(actionPendingText('unpublish'), 'Unpublishing…');
  });

  it('keepPollingBackup: a (possibly stale) error keeps the poll going, like waiting', () => {
    assert.equal(keepPollingBackup('waiting'), true);
    assert.equal(keepPollingBackup('error'), true);
    assert.equal(keepPollingBackup('backed-up'), false);
    assert.equal(keepPollingBackup('not-connected'), false);
  });

  it('createLiveTracker: opening another document cancels the live poll', () => {
    const live = createLiveTracker();
    const t = live.start('doc_a');
    assert.equal(live.docOpened('doc_a'), false); // reloaded after publish: same post
    assert.equal(live.current(t), true);
    assert.equal(live.docOpened('doc_b'), true);
    assert.equal(live.current(t), false);
    const t2 = live.start('doc_b');
    live.cancel();
    assert.equal(live.current(t2), false);
  });
  it('afterAction: a save after the action\'s own save keeps the edits held and skips the live check', () => {
    assert.deepEqual(afterAction(3, 3), { clearHeld: true, watchLive: true });
    assert.deepEqual(afterAction(3, 4), { clearHeld: false, watchLive: false });
  });

  it('heldOnLoad: a published post whose page is not live yet, from GET state', () => {
    assert.equal(heldOnLoad({ status: 'published' }, { notLive: true }), true);
    assert.equal(heldOnLoad({ status: 'published' }, { notLive: false }), false);
    assert.equal(heldOnLoad({ status: 'draft' }, { notLive: true }), false);
    assert.equal(heldOnLoad({ status: 'published' }, null), false);
    // The document's own live answer wins: a page whose content is what was published is not held
    assert.equal(heldOnLoad({ status: 'published' }, { notLive: true }, 'live'), false);
    assert.equal(heldOnLoad({ status: 'published' }, { notLive: true }, 'live-changed'), true);
  });

  it("heldAfterSave: a save of a published post is held unless its answer says it is live (an undo back to what was published)", () => {
    assert.equal(heldAfterSave('live-changed'), true);
    assert.equal(heldAfterSave('live'), false);
    assert.equal(heldAfterSave(undefined), true); // no answer: as before, held
  });
});

describe('saveErrorMessage', () => {
  it("shows the server's validation errors, not a generic message", () => {
    const err = Object.assign(new Error('Validation failed'), {
      status: 400, data: { error: 'Validation failed', errors: ['blocks[0]: component "x-zz" is not on for this site', 'blocks[2]: bad'] },
    });
    assert.equal(saveErrorMessage(err), 'Not saved: blocks[0]: component "x-zz" is not on for this site; blocks[2]: bad');
  });
  it("falls back to the error's message", () => {
    assert.equal(saveErrorMessage(Object.assign(new Error('Saved, but not synced'), { status: 422, data: {} })), 'Saved, but not synced');
    assert.equal(saveErrorMessage(new Error('boom')), 'boom');
  });

  it('publishFailure covers apply', () => {
    assert.equal(publishFailure({ status: 502, data: { error: 'no network' } }, 'apply').message, "Applied on this computer, but couldn't push: no network");
    assert.equal(actionPendingText('apply'), 'Applying…');
    assert.equal(publishFailure({ status: 409, data: { error: 'The theme was changed on another computer. Review it and apply again.' } }, 'apply').message,
      'The theme was changed on another computer. Review it and apply again.');
    assert.deepEqual(publishFailure({ status: 422, data: { error: 'Build failed', log: 'boom' } }, 'apply'),
      { message: 'Build failed', log: 'boom', reload: false, poll: false });
  });
});

describe('restrictedDoneText', () => {
  it('names the level and says the page was not checked live', () => {
    assert.equal(restrictedDoneText('publish', 'friends'), 'Published for friends (not checked live)');
    assert.equal(restrictedDoneText('update', 'friends'), 'Updated for friends (not checked live)');
    assert.equal(restrictedDoneText('publish', 'private'), 'Published as private (not checked live)');
    assert.equal(restrictedDoneText('update', 'private'), 'Updated as private (not checked live)');
  });
  it('an unknown level reads as private', () => {
    assert.equal(restrictedDoneText('publish', 'Friends'), 'Published as private (not checked live)');
  });
});

describe('take over (a page Vanilla Press did not make at the address)', () => {
  const TEXT = "There's already a page at /about/ that Vanilla Press didn't make. Replace it with this one?";
  const refusal = () => Object.assign(new Error(TEXT), { status: 409, data: { code: 'take-over', url: '/about/', error: TEXT } });

  it('takeOverAsk: the exact confirm text and a Replace button; null for any other error', () => {
    assert.deepEqual(takeOverAsk(refusal()), { heading: 'Replace the page at /about/?', body: TEXT, confirm: 'Replace', url: '/about/' });
    assert.equal(takeOverAsk(Object.assign(new Error('x'), { status: 409, data: { accessWarnings: [] } })), null);
    assert.equal(takeOverAsk(Object.assign(new Error('x'), { status: 400, data: { code: 'take-over' } })), null);
    assert.equal(takeOverAsk(null), null);
  });

  it('Publish refused: asks the exact text; Replace sends it again with takeOver: true', async () => {
    const sent = [];
    const asked = [];
    const result = await withTakeOver(async (extra) => {
      sent.push(extra);
      if (!extra.takeOver) throw refusal();
      return { status: 'pushed', url: '/about/' };
    }, async (q) => { asked.push(q); return true; });
    assert.deepEqual(result, { status: 'pushed', url: '/about/' });
    assert.deepEqual(sent, [{}, { takeOver: true }]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].body, TEXT);
  });

  it('Cancel: sent once, nothing more (the draft stays unpublished)', async () => {
    const sent = [];
    const result = await withTakeOver(async (extra) => { sent.push(extra); throw refusal(); }, async () => false);
    assert.equal(result, TAKE_OVER_DECLINED);
    assert.deepEqual(sent, [{}]);
  });

  it('any other error is thrown as it was, without asking', async () => {
    let asked = false;
    const err = Object.assign(new Error('Build failed'), { status: 502, data: {} });
    await assert.rejects(withTakeOver(async () => { throw err; }, async () => { asked = true; return true; }), err);
    assert.equal(asked, false);
  });
});

describe('publishFailureNotice', () => {
  it('a build failure is an error with the log (whole) in details', async () => {
    const { publishFailure, publishFailureNotice } = await import('../../editor/assets/js/site-context.js');
    const f = publishFailure(Object.assign(new Error('x'), { status: 422, data: { log: 'line1\n  line2' } }), 'publish');
    const n = publishFailureNotice(f, 'publish');
    assert.equal(n.tone, 'error');
    assert.match(n.text, /^Build failed/);
    assert.equal(n.details, 'line1\n  line2');
    assert.match(publishFailureNotice(f, 'update').text, /previous version/);
  });

  it('conflicting files are a list; anything else is just the message', async () => {
    const { publishFailure, publishFailureNotice } = await import('../../editor/assets/js/site-context.js');
    const c = publishFailureNotice(publishFailure(Object.assign(new Error('x'), { status: 409, data: { error: 'Conflict.', files: ['a.md'] } }), 'update'), 'update');
    assert.deepEqual(c.details, ['a.md']);
    assert.match(c.text, /Conflicting files:$/);
    const p = publishFailureNotice(publishFailure(new Error('boom'), 'publish'), 'publish');
    assert.equal(p.text, 'boom');
    assert.equal(p.details, undefined);
  });
});
