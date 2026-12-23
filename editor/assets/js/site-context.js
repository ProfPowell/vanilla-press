/**
 * Which site the editor is editing, from `?site=<id>` (the app's editor),
 * and the pure helpers that depend on it. No DOM: tested in Node.
 *
 * Without `?site=` (as in `vp serve`) everything here is a no-op: the API
 * base is `/api` and media URLs are left alone.
 *
 * @module editor/site-context
 */

/**
 * The site id in a query string, or null.
 * @param {string} search - e.g. `location.search`
 * @returns {string|null}
 */
export function siteFromSearch(search) {
  return new URLSearchParams(search || '').get('site') || null;
}

/**
 * The API base: `/api/sites/<site>` for a site, else `/api`.
 * @param {string|null} site
 * @returns {string}
 */
export function apiBase(site) {
  return site ? `/api/sites/${encodeURIComponent(site)}` : '/api';
}

const mediaPrefix = (site) => `/sites/${encodeURIComponent(site)}/media/`;

/**
 * The URL to show a stored media URL at. A stored `/media/<file>` is served
 * by the app at `/sites/<site>/media/<file>`; anything else is unchanged.
 * For display only: the stored URL never changes.
 * @param {string} url
 * @param {string|null} site
 * @returns {string}
 */
export function displayMediaUrl(url, site) {
  if (!site || typeof url !== 'string' || !url.startsWith('/media/')) return url;
  return mediaPrefix(site) + url.slice('/media/'.length);
}

/**
 * The inverse of `displayMediaUrl`: the URL to store for one read back from the DOM.
 * @param {string} url
 * @param {string|null} site
 * @returns {string}
 */
export function storedMediaUrl(url, site) {
  if (!site || typeof url !== 'string') return url;
  const prefix = mediaPrefix(site);
  return url.startsWith(prefix) ? '/media/' + url.slice(prefix.length) : url;
}

/**
 * Where the backup stands for a save made at `savedAt`. A backup never
 * changes the live site (edits to a published post go live on Update).
 * @param {{ pending: number, lastPushAt: string|null, error: string|null, connected: boolean }} status - GET /status
 * @param {number} savedAt - ms since epoch
 * @returns {'backed-up'|'waiting'|'not-connected'|'error'}
 */
export function backupOutcome(status, savedAt) {
  if (!status.connected) return 'not-connected';
  if (status.error) return 'error';
  const pushedAt = status.lastPushAt ? Date.parse(status.lastPushAt) : NaN;
  if (status.pending === 0 && pushedAt >= savedAt) return 'backed-up';
  return 'waiting';
}

/**
 * The header's one primary button, from the server's `live` answer: Publish
 * for a draft, Live ✓ (disabled) when the page is live and unchanged, Update
 * live page when it has changes (or when `live` is not known yet).
 * @param {{ status?: string }} meta
 * @param {'draft'|'live'|'live-changed'} [live]
 * @returns {{ text: 'Publish'|'Live ✓'|'Update live page', action: 'publish'|'update'|null, disabled: boolean }}
 */
export function primaryAction(meta, live) {
  if (meta?.status !== 'published') return { text: 'Publish', action: 'publish', disabled: false };
  if (live === 'live') return { text: 'Live ✓', action: null, disabled: true };
  return { text: 'Update live page', action: 'update', disabled: false };
}

const BACK_LABELS = { pages: 'Pages', posts: 'Posts', notes: 'Notes' };

/**
 * The top bar's back link: it names the list the open document belongs to
 * and returns to it (`?collection=` opens that list).
 * @param {{ collection?: string }} meta
 * @param {Record<string, { label?: string }>} [collectionsConfig]
 * @param {string} siteId
 * @returns {{ text: string, href: string }}
 */
export function backLink(meta, collectionsConfig, siteId) {
  const name = meta?.collection || 'posts';
  const text = collectionsConfig?.[name]?.label || BACK_LABELS[name] || name.charAt(0).toUpperCase() + name.slice(1);
  return { text, href: `/app/site.html?site=${encodeURIComponent(siteId)}&collection=${encodeURIComponent(name)}` };
}

/**
 * What a document is called in the menu and confirmations: the collection's
 * configured `singular`, else page / note, else post.
 * @param {{ collection?: string }} meta
 * @param {Record<string, { singular?: string }>} [collectionsConfig]
 * @returns {string}
 */
export function docNoun(meta, collectionsConfig) {
  const name = meta?.collection || 'posts';
  return collectionsConfig?.[name]?.singular || NOUNS[name] || 'post';
}

const NOUNS = { pages: 'page', notes: 'note' };

/**
 * The items of the header's "⋯" menu, in groups: View live page and Copy link
 * (when live); Unpublish… and Delete; then a Developer heading with Export
 * JSON and Block tree. Unpublish is in the menu only in the app (site mode);
 * in `vp serve` it stays in the meta panel.
 * @param {{ status?: string }} meta
 * @param {{ siteMode: boolean, liveUrl: string|null, noun?: string, live?: 'draft'|'live'|'live-changed' }} ctx
 * @returns {Array<{ id?: string, text?: string, danger?: boolean, disabled?: boolean, title?: string, separator?: boolean, heading?: string }>}
 */
export function moreMenuItems(meta, { siteMode, liveUrl, noun = 'post', live }) {
  const published = meta?.status === 'published';
  const view = [];
  if (liveUrl) view.push({ id: 'live', text: 'View live page' }, { id: 'copy', text: 'Copy link' });
  // Live and unchanged: the primary button is disabled, but a change the fingerprint misses
  // (alt text, a layout default, a renderer upgrade) still needs a way to re-publish.
  if (siteMode && published && live === 'live') view.push({ id: 'update-anyway', text: 'Update live page anyway' });
  const remove = [];
  if (siteMode && published) remove.push({ id: 'unpublish', text: 'Unpublish…', danger: true });
  remove.push(published
    ? { id: 'delete', text: `Delete ${noun}…`, danger: true, disabled: true, title: 'Unpublish it first' }
    : { id: 'delete', text: `Delete ${noun}…`, danger: true });
  const developer = [
    { heading: 'Developer' },
    { id: 'export', text: 'Export JSON' },
    { id: 'ast', text: 'Block tree' },
  ];
  return [view, remove, developer].filter((g) => g.length)
    .flatMap((g, i) => (i ? [{ separator: true }, ...g] : g));
}

/**
 * The words of an Unpublish or Delete confirmation.
 * @param {'unpublish'|'delete'} kind
 * @param {{ title: string, liveUrl: string|null, short?: boolean, noun?: string }} post - short: a short post (it has no title)
 * @returns {{ heading: string, body: string, confirm: string }}
 */
export function confirmText(kind, { title, liveUrl, short = false, noun = 'post' }) {
  const what = short ? 'this short post' : `"${title}"`;
  if (kind === 'delete') {
    return {
      heading: `Delete ${what}?`,
      body: `This removes the ${noun} and its page file. It can be recovered only from git history.`,
      confirm: `Delete ${noun}`,
    };
  }
  return {
    heading: `Unpublish ${what}?`,
    body: `${liveUrl || 'The live page'} stops working once the site rebuilds. The ${noun} stays here as a draft.`,
    confirm: 'Unpublish',
  };
}

const PENDING = { publish: 'Publishing…', update: 'Updating…', unpublish: 'Unpublishing…', apply: 'Applying…' };

/**
 * The action slot's text while an action runs (and while the live check waits).
 * @param {'publish'|'update'|'unpublish'|'apply'} action
 * @returns {string}
 */
export function actionPendingText(action) {
  return PENDING[action];
}

/**
 * After Publish or Update of a friends or private post: it is not checked live
 * (only signed-in readers can see it, so the public URL answers the 404).
 * @param {'publish'|'update'} action
 * @param {string} access - the post's level; anything but `friends` reads as private
 * @returns {string}
 */
export function restrictedDoneText(action, access) {
  const done = action === 'update' ? 'Updated' : 'Published';
  return `${done} ${access === 'friends' ? 'for friends' : 'as private'} (not checked live)`;
}

/**
 * Whether the backup poll goes on after this outcome. An error may be stale
 * (from an earlier push), so it keeps polling until a newer push succeeds or
 * the poll's time bound runs out.
 * @param {ReturnType<typeof backupOutcome>} outcome
 * @returns {boolean}
 */
export function keepPollingBackup(outcome) {
  return outcome === 'waiting' || outcome === 'error';
}

/**
 * After a publish/update/unpublish succeeded (or was committed): were its
 * edits the newest? `savesAtAction` is the real-save count right after the
 * action's own save; a save after it is not in this build, so the post stays
 * held and the live check (which would say Live) is skipped.
 * @param {number} savesAtAction
 * @param {number} savesNow
 * @returns {{ clearHeld: boolean, watchLive: boolean }}
 */
export function afterAction(savesAtAction, savesNow) {
  const newest = savesNow === savesAtAction;
  return { clearHeld: newest, watchLive: newest };
}

/**
 * Whether a post opened with saved edits that are not live yet (GET .../state).
 * The document's own `live` answer wins: `live` means its content is what was
 * published (the page file can differ from the pushed one by its dates alone).
 * @param {{ status?: string }|null} meta
 * @param {{ notLive?: boolean }|null} state
 * @param {'draft'|'live'|'live-changed'} [live]
 * @returns {boolean}
 */
export function heldOnLoad(meta, state, live) {
  return meta?.status === 'published' && state?.notLive === true && live !== 'live';
}

/**
 * Whether a real save of a published post leaves edits that are not live
 * (the settings panel's note). The save's `live` answer decides: an undo back
 * to what was published is `live` again, so nothing is held. No answer: held.
 * @param {'draft'|'live'|'live-changed'|undefined} live
 * @returns {boolean}
 */
export function heldAfterSave(live) {
  return live !== 'live';
}

/**
 * Token bookkeeping for the live poll, so a poll never reports on another
 * post: `start(docId)` returns a token, `current(token)` says whether it
 * still counts; `docOpened(docId)` cancels the poll (true) when a different
 * document is opened, `cancel()` always does.
 */
export function createLiveTracker() {
  let token = 0;
  let docId = null;
  return {
    start(id) { docId = id; return ++token; },
    current(t) { return t === token; },
    cancel() { token++; },
    docOpened(id) {
      if (id === docId) return false;
      docId = id;
      token++;
      return true;
    },
  };
}

/**
 * What to show after POST publish/update/unpublish (or the Theme screen's Apply) failed.
 *
 * - 422 with a log: the build failed; nothing was applied.
 * - 409 with `files`, or 502: the change was applied and committed on this
 *   computer, only the push failed, so the editor reloads the document. The
 *   server's error text (which names the next step) is kept.
 * - Anything else (e.g. the save preflight's 409): the server's error text; nothing applied.
 *
 * A failure never starts the live poll.
 * @param {{ status?: number, message?: string, data?: { error?: string, log?: string, files?: string[] } }} err
 * @param {'publish'|'update'|'unpublish'|'apply'} action
 * @returns {{ message: string, reload: boolean, poll: false, log?: string, files?: string[] }}
 */
export function publishFailure(err, action) {
  const data = err.data || {};
  const errorText = data.error || err.message || ({ update: 'Update failed', apply: 'Apply failed' }[action] || 'Publish failed');
  const done = { publish: 'Published', update: 'Updated', unpublish: 'Unpublished', apply: 'Applied' }[action];
  const applied = `${done} on this computer, but couldn't push`;
  if (err.status === 422 && data.log !== undefined) {
    return { message: 'Build failed', log: data.log, reload: false, poll: false };
  }
  if (err.status === 409 && Array.isArray(data.files)) {
    return {
      message: `${applied}: ${data.error || 'GitHub has changes that conflict with yours'}`,
      files: data.files, reload: true, poll: false,
    };
  }
  if (err.status === 502) return { message: `${applied}: ${errorText}`, reload: true, poll: false };
  return { message: errorText, reload: false, poll: false };
}

/** Strip key of the live/outcome messages that a later save makes stale (and only those). */
export const LIVE_NOTICE_KEY = 'live';

/**
 * The strip message for a failed publish/update/unpublish (see publishFailure).
 * A build log goes in `details` as one string (shown in a <pre>).
 * @param {{ message: string, log?: string, files?: string[] }} failure
 * @param {'publish'|'update'|'unpublish'|'apply'} action
 * @returns {{ tone: 'error', text: string, details?: string|string[] }}
 */
export function publishFailureNotice(failure, action) {
  if (failure.log !== undefined) {
    return {
      tone: 'error',
      text: action === 'update'
        ? 'Build failed. Nothing was pushed, and the live site still has the previous version.'
        : "Build failed. Nothing was pushed, and the post's status is unchanged.",
      details: String(failure.log),
    };
  }
  if (failure.files) return { tone: 'error', text: `${failure.message.replace(/\.$/, '')}. Conflicting files:`, details: failure.files };
  return { tone: 'error', text: failure.message };
}

/**
 * What the save status says when a save failed: the server's validation
 * errors when it sent them (400), so the writer knows what to fix; else the
 * error's own message.
 * @param {Error & { data?: { errors?: string[] } }} err
 * @returns {string}
 */
export function saveErrorMessage(err) {
  const errors = err?.data?.errors;
  if (Array.isArray(errors) && errors.length) return `Not saved: ${errors.join('; ')}`;
  return err?.message || 'Not saved';
}

/** The site being edited in this page, or null (no `?site=`, or not in a browser). */
export const SITE = typeof location === 'undefined' ? null : siteFromSearch(location.search);

/** What `withTakeOver` gives when the owner chose Cancel: nothing was sent again. */
export const TAKE_OVER_DECLINED = Symbol('take over declined');

/**
 * The confirm panel's question for a refusal because a page Vanilla Press
 * didn't make is at the address (409 `{ code: 'take-over', url, error }`):
 * the server's exact text, and Replace (`url`: the page's, for the caller). Null for any other error.
 * @param {Error & { status?: number, data?: { code?: string, url?: string, error?: string } }} err
 * @returns {{ heading: string, body: string, confirm: string, url: string }|null}
 */
export function takeOverAsk(err) {
  if (err?.status !== 409 || err.data?.code !== 'take-over') return null;
  return { heading: `Replace the page at ${err.data.url}?`, body: err.data.error, confirm: 'Replace', url: err.data.url };
}

/**
 * Send a request (Publish, Update or a save); when it is refused because a
 * page Vanilla Press didn't make is at the address, ask, and on Replace send
 * it again with `takeOver: true`. Cancel sends nothing more.
 * @template T
 * @param {(extra: { takeOver?: true }) => Promise<T>} send
 * @param {(question: { heading: string, body: string, confirm: string, url: string }) => Promise<boolean>} ask
 * @returns {Promise<T|typeof TAKE_OVER_DECLINED>}
 */
export async function withTakeOver(send, ask) {
  try {
    return await send({});
  } catch (err) {
    const question = takeOverAsk(err);
    if (!question) throw err;
    if (!(await ask(question))) return TAKE_OVER_DECLINED;
    return send({ takeOver: true });
  }
}
