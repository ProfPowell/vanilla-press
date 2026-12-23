/**
 * The editor's top bar and layout: the app's editor
 * (`/editor/?site=<id>#doc-<docId>`, "site mode") and `vp serve`.
 *
 * - The top bar shows a back link naming the list (`← Pages`, `← Notes`; site mode only) and the site name, Preview draft, the "⋯" menu
 *   (Export JSON, block tree, View live page, Delete, and in site mode Unpublish), the
 *   primary button (Publish; Live ✓ when live and unchanged; Update live page) and the Settings panel toggle.
 *   Unpublish and Delete ask first, in a `<confirm-panel>`.
 * - The Post settings panel can be hidden, which is remembered in
 *   localStorage. While it is hidden, a component under the cursor marks the
 *   toggle with a dot (`data-attention`) instead of opening it; a save
 *   conflict opens it (not remembered). "Show block tree" swaps its contents
 *   for the block tree.
 * - The status bar (`<status-bar>`, at the bottom) shows the save state
 *   (`Saving…`, `Saved`, `Unsaved`, errors in red) and, in site mode, GitHub:
 *   `GitHub: connected` once the backup has pushed (GET /status), `not
 *   connected` (grey), `not pushed` (red: a publish committed but not pushed)
 *   or `Saved, but not backed up: <error>` (red). A backup never changes the
 *   live site: after a save of a published post any `Live` link is cleared
 *   until Update (the status bar's live item comes from the document, editor.js).
 * - Publish / Update first list any image with no alt text in a
 *   `<confirm-panel>` (both modes); then they save, POST publish / update
 *   (build, commit, push) and poll the live check until the page is up.
 *   A page Vanilla Press didn't make at the address (409 `take-over`) is
 *   replaced only after its question is answered Replace; Cancel changes nothing.
 * - The writing area (site mode) shows the site theme, or the open post's own
 *   page theme with the site header strip and the "Page theme: <name>" chip
 *   (GET /theme, loaded once; see pane-theme.js).
 * - In `vp serve` (no `?site=`) the panel ends with the doc browser and theme
 *   picker; the primary button runs the meta panel's publish toggle, and
 *   Unpublish stays in the meta panel.
 *
 * @module editor/site-mode
 */

import {
  SITE, backupOutcome, publishFailure, keepPollingBackup, createLiveTracker,
  primaryAction, backLink, docNoun, moreMenuItems, confirmText, actionPendingText, publishFailureNotice, LIVE_NOTICE_KEY, afterAction, heldOnLoad, heldAfterSave, restrictedDoneText,
  withTakeOver, TAKE_OVER_DECLINED,
} from './site-context.js';
import { api } from './api-client.js';
import { postUrlPath } from '../../../src/sync/paths.js';
import { getCurrentMeta, getCurrentDocId } from './meta-state.js';
import { saveDocument, loadDocument, deleteDoc, exportDocument, getEditorDoc } from './editor.js';
import { toBlockAst, toRegionsAst } from './ast.js';
import { altWarnings, altWarningText, accessWarningText, cardWarningText } from './alt-check.js';
import { isShortPost, publishLabel, blueskyReady, getShareable } from './short-post.js';
import {
  offerShare, createShareChoice, deleteChoice, failureAsk, asksPublishAnyway, updateRefusedLine, NOT_DELETED_LINE, publishShare, updateShare, hasSent, NOT_EDITED_LINE,
  asksDeleteOnUpdate, updateDeleteAsk, NOT_DELETED_UPDATE_LINE,
} from './bluesky-share.js';
import { paneTheme, applyPaneTheme, siteThemes } from './pane-theme.js';

const SETTINGS_KEY = 'vp.settingsHidden';
const BACKUP_POLL_MS = 5000;
const BACKUP_POLL_FOR_MS = 180000; // the backup pushes at most 120 s after the first save
const LIVE_POLL_MS = 10000;
const LIVE_POLL_FOR_MS = 300000;

let shell = null;
let els = null;
let busy = false;
/** The editor's last save status; `saved` right after `saving` is a real save, not a document load. */
let lastStatus = 'saved';
const backup = { timer: null, savedAt: 0, noticed: '' };
/** The strip message for a failed backup (so a later good backup drops just it). */
const BACKUP_KEY = 'backup';
const PREVIEW_KEY = 'preview';
/** While an action runs: its pending text (Publishing…), shown on the primary button itself. */
let pendingText = '';
const live = createLiveTracker();
let liveTimer = null;
/** The open published post has saved edits that are not live yet (until Update). */
let held = false;

/** Set `held`, and tell the settings panel's status box. */
function setHeld(value) {
  held = value;
  document.querySelector('meta-panel')?.setLiveOutOfDate?.(value);
}
/** What the last save changed (its `notices`), shown with the saved state until the next save. */
let savedNotices = [];
/** Real saves so far: a save during an action means the action did not carry the newest edit. */
let saveCount = 0;

/** Whether the editor runs in the app for one site. */
export const isSiteMode = Boolean(SITE);

/** The site's name and public address (GET /api/sites); null in `vp serve` or before they load. */
let siteInfo = null;
/** Settles once siteInfo and collections have loaded (or failed to); liveUrl() is final after it. */
let siteInfoLoaded = Promise.resolve();
/** The site's collections config, for a post's public path. */
let collections = {};
/** GET /theme's setting and themes (with the adjustments file), once loaded; null outside site mode. */
let themeData = null;
/** The one GET /theme request. */
let themeLoad = null;

/**
 * Wire the header and layout. Call once, after the editor view exists.
 */
export function initSiteMode() {
  shell = document.querySelector('editor-shell');
  const header = shell?.querySelector('[data-site-header]');
  if (!header) return;
  els = {
    header,
    back: header.querySelector('[data-back-to-posts]'),
    backText: header.querySelector('[data-back-text]'),
    rule: header.querySelector('[data-site-name-rule]'),
    siteName: header.querySelector('[data-site-name]'),
    settings: header.querySelector('[data-settings-toggle]'),
    preview: header.querySelector('[data-site-preview]'),
    more: header.querySelector('[data-more-menu]'),
    primary: header.querySelector('[data-site-primary]'),
    confirm: shell.querySelector('[data-confirm]'),
    status: shell.querySelector('status-bar'),
  };

  shell.classList.add('has-header');
  header.hidden = false;
  if (SITE) {
    shell.classList.add('site-mode');
    showBackLink(getCurrentMeta());
    siteInfoLoaded = loadSiteInfo();
    loadThemeData();
    loadGitHubState();
  } else {
    // vp serve: no site to go back to or name
    els.back.hidden = true;
    els.rule.hidden = true;
    els.siteName.hidden = true;
  }

  els.settings.addEventListener('click', () => setSettingsHidden(!shell.classList.contains('settings-hidden'), true));
  els.preview.addEventListener('click', SITE ? preview : () => document.querySelector('meta-panel [data-preview]')?.click());
  els.primary.addEventListener('click', onPrimary);
  els.more.addEventListener('more-select', (e) => onMore(e.detail.id));
  shell.addEventListener('component-settings-change', updateAttention);

  setSettingsHidden(readSettingsHidden(), false);
  onMetaUpdate(getCurrentMeta());

  window.addEventListener('pagehide', stopPolling);
}

/** The site's name for the bar, and its address and collections for "View live page". */
async function loadSiteInfo() {
  try {
    const res = await fetch('/api/sites');
    const sites = res.ok ? await res.json() : [];
    siteInfo = (Array.isArray(sites) ? sites : sites.sites || []).find((s) => s.id === SITE) || null;
  } catch { /* the bar just has no name */ }
  els.siteName.textContent = siteInfo?.name || '';
  const stripName = shell.querySelector('[data-site-strip-name]');
  if (stripName) stripName.textContent = siteInfo?.name || '';
  try {
    const { value } = await api.getConfig('collections');
    collections = value ? JSON.parse(value) : {};
  } catch { /* defaults */ }
  showBackLink(getCurrentMeta());
  refreshMenu(getCurrentMeta());
}

/**
 * Load the site's theme setting and theme list (site mode, once) and show the
 * open post in it. Resolves to `{ setting, themes, vb }`, or null outside site
 * mode or when it could not load (the pane is then left unthemed).
 * @returns {Promise<{ setting: object|null, themes: object[] }|null>}
 */
export function loadThemeData() {
  if (!SITE) return Promise.resolve(null);
  themeLoad ||= api.getTheme().then(
    (res) => {
      const setting = res?.setting || null;
      themeData = { setting, themes: siteThemes(setting, res?.themes, SITE), vb: res?.vb || null };
      showPaneTheme(getCurrentMeta());
      return themeData;
    },
    () => null,
  );
  return themeLoad;
}

/** The loaded `{ setting, themes }`; null outside site mode or before it loads. */
export function getThemeData() {
  return themeData;
}

/** Theme the writing area for `meta` (once the theme data is in). */
function showPaneTheme(meta) {
  if (!themeData || !meta) return;
  applyPaneTheme(paneTheme(themeData.setting, meta, themeData.themes));
}

/** Re-theme the writing area for the open post (after Post settings › Appearance changes it). */
export function refreshPaneTheme() {
  showPaneTheme(getCurrentMeta());
}

/** The public URL of the open post when it is published and the site has an address, else null. */
function liveUrl(meta) {
  if (!SITE || !siteInfo?.siteUrl || meta?.status !== 'published') return null;
  return siteInfo.siteUrl.replace(/\/+$/, '') + postUrlPath({ meta }, collections);
}

function refreshMenu(meta) {
  els.more.setItems(moreMenuItems(meta, { siteMode: Boolean(SITE), liveUrl: liveUrl(meta), noun: docNoun(meta, collections), live: liveState }));
}

// --- Layout ---

/**
 * @param {boolean} hidden
 * @param {boolean} remember - store the choice (a conflict shows the panel without storing)
 */
function setSettingsHidden(hidden, remember) {
  shell.classList.toggle('settings-hidden', hidden);
  els.settings.setAttribute('aria-pressed', String(!hidden));
  if (remember) {
    try { localStorage.setItem(SETTINGS_KEY, hidden ? '1' : '0'); } catch { /* storage off */ }
  }
  updateAttention();
}

function readSettingsHidden() {
  try { return localStorage.getItem(SETTINGS_KEY) === '1'; } catch { return false; }
}

/** With the panel hidden, a component under the cursor puts a dot on the settings toggle. */
function updateAttention() {
  const attention = shell.classList.contains('settings-hidden') && shell.classList.contains('component-open');
  els.settings.toggleAttribute('data-attention', attention);
  els.settings.setAttribute('aria-label', attention ? 'Settings panel (component settings available)' : 'Settings panel');
}

// --- Results: the message strip under the top bar ---

/** The strip: <save-bar>, which also holds save problems (a problem wins; a result waits). */
const strip = () => document.querySelector('save-bar');

/**
 * Show a result in the strip. Completed outcomes are 'done' (clear after 6 s);
 * 'info' is a neutral note (a cancel); 'warn' and 'error' stay until dismissed or replaced.
 * @param {'done'|'info'|'warn'|'error'} tone
 * @param {string} text
 * @param {{ details?: string[], link?: string, key?: string }} [extra]
 */
function notify(tone, text, extra = {}) {
  strip()?.notify({ tone, text, ...extra });
}

/** Drop the strip's message (only the one with `key`, when given). */
function clearNotice(key) {
  // The backup error may return once its message is gone by any route but Dismiss
  if (key === undefined || key === BACKUP_KEY) backup.noticed = '';
  strip()?.clearNotice(key);
}

/**
 * Add the "item cards that show nothing" note (a warning that goes with an outcome) to a message:
 * the strip holds one message, so the note rides with the outcome and the tone is at least 'warn'.
 */
function withCards(tone, text, extra, cardNote) {
  if (!cardNote) return [tone, text, extra];
  return [tone === 'error' ? 'error' : 'warn', `${text} ${cardNote.message}`, { ...extra, details: cardNote.items }];
}

// --- Save state and draft backup ---

/**
 * The editor's save status changed (from editor-shell).
 * @param {'saved'|'saving'|'unsaved'|'conflict'|'error'} status
 * @param {string} [message]
 */
export function onSaveStatus(status, message) {
  if (!els) return;
  const realSave = status === 'saved' && lastStatus === 'saving';
  lastStatus = status;
  switch (status) {
    case 'saving':
      els.status?.setSave('saving');
      break;
    case 'saved':
      // A save's notices (message) stay with its saved state; any other 'saved' (a load) clears them
      savedNotices = realSave && message ? [message] : [];
      if (realSave) saveCount++;
      if (SITE && realSave && getCurrentMeta()?.status === 'published') {
        // This edit is not live: a Live link (or a running live check) is out of date.
        // The save's answer (showLive runs first) says whether it is: an undo can make it live again.
        setHeld(heldAfterSave(liveState));
        cancelLive();
        clearNotice(LIVE_NOTICE_KEY); // only the Live / outcome message; a problem stays until dismissed
      }
      els.status?.setSave('saved', savedNotices.join(' ') || undefined);
      if (SITE && realSave) watchBackup();
      break;
    case 'unsaved': els.status?.setSave('unsaved'); break;
    case 'conflict':
      els.status?.setSave('conflict');
      setSettingsHidden(false, false); // the conflict notice lives in the settings panel
      shell.inspectorOpen = false; // with the settings, not the block tree
      break;
    default: els.status?.setSave('error', message || 'Not saved');
  }
}

/** A publish was committed here but not pushed: GitHub stays `not pushed` until a push goes through. */
let notPushed = false;

/** The status bar's GitHub item; a backup that pushed clears `not pushed`, nothing else does. */
function setGitHub(state, message) {
  if (state === 'not-pushed') notPushed = true;
  else if (state === 'connected') notPushed = false;
  else if (notPushed && state === 'not-connected') state = 'not-pushed';
  els.status?.setGitHub(state, message);
}

/** Site mode: the status bar's GitHub item as the app stands now (GET /status, once). */
async function loadGitHubState() {
  let status;
  try { status = await api.getStatus(); } catch { return; }
  if (notPushed) return; // a publish while this loaded knows better
  const outcome = backupOutcome(status, 0);
  if (outcome === 'not-connected') setGitHub('not-connected');
  else if (outcome === 'error') setGitHub('error', status.error);
  else setGitHub('connected');
}

/** Poll GET /status until the save at `now` is backed up (or we know it won't be). */
function watchBackup() {
  backup.savedAt = Date.now();
  if (backup.timer) return; // already polling: it now waits for this save
  const tick = async () => {
    backup.timer = null;
    let status;
    try {
      status = await api.getStatus();
    } catch {
      status = null; // the app is busy or restarting: try again
    }
    if (lastStatus !== 'saved') return; // typing again, or an error: the next save polls again
    const outcome = status ? backupOutcome(status, backup.savedAt) : 'waiting';
    if (outcome === 'backed-up') {
      clearNotice(BACKUP_KEY);
      backup.noticed = '';
      return setGitHub('connected');
    }
    if (outcome === 'not-connected') return setGitHub('not-connected');
    // An error may be from an earlier push: show it, but keep waiting for a newer push.
    if (outcome === 'error') {
      setGitHub('error', status.error);
      // The strip says it too (once per message: a repeat poll does not bring back a dismissed one)
      const text = `Saved, but not backed up: ${status.error}`;
      if (backup.noticed !== text) {
        backup.noticed = text;
        notify('error', text, { key: BACKUP_KEY });
      }
    }
    if (keepPollingBackup(outcome) && Date.now() - backup.savedAt < BACKUP_POLL_FOR_MS) {
      backup.timer = setTimeout(tick, BACKUP_POLL_MS);
    }
  };
  backup.timer = setTimeout(tick, BACKUP_POLL_MS);
}

function cancelLive() {
  clearTimeout(liveTimer);
  liveTimer = null;
  live.cancel();
}

function stopPolling() {
  clearTimeout(backup.timer);
  backup.timer = null;
  cancelLive();
}

// --- Publish / Unpublish ---

/**
 * The current document's meta changed (loaded, saved, published): label the button and the menu.
 * @param {Object} meta
 */
export function onMetaUpdate(meta) {
  if (!els || !meta) return;
  if (live.docOpened(getCurrentDocId())) {
    // Another post is open: a live poll (and its result) belonged to the last one.
    clearTimeout(liveTimer);
    liveTimer = null;
    blueskyKnown = null; // Services may have changed since the last post
    setHeld(false);
    clearNotice();
    if (SITE) loadHeld(getCurrentDocId());
  }
  refreshPrimary(meta);
  showBackLink(meta);
  if (SITE && blueskyKnown === null) loadBlueskyReady();
  refreshMenu(meta);
  showPaneTheme(meta);
}

/** Whether Bluesky is ready on the Services screen: null until asked, then true or false. */
let blueskyKnown = null;

/** The back link names the open document's list (site mode only). */
function showBackLink(meta) {
  if (!SITE || !els) return;
  const { text, href } = backLink(meta, collections, SITE);
  els.back.href = href;
  els.backText.textContent = text;
}

/** The document's `live` answer ('draft'|'live'|'live-changed'), as the editor last showed it. */
let liveState;

/** The primary button's text: Publish and post to Bluesky for a public short post when Bluesky is ready. */
function primaryLabel(meta) {
  const { text } = primaryAction(meta, liveState);
  return text === 'Publish' ? publishLabel(meta, blueskyKnown === true, getShareable()) : text;
}

/** The primary button's text and disabled state, from the meta and `live` (disabled too while an action runs). */
function refreshPrimary(meta = getCurrentMeta()) {
  if (!els) return;
  els.primary.textContent = pendingText || primaryLabel(meta);
  els.primary.disabled = busy || primaryAction(meta, liveState).disabled;
}

// The editor's `live` changed (a save, a load, an edit): the same value feeds the status bar
document.addEventListener('vp-live', (e) => { liveState = e.detail.live; refreshPrimary(); if (els) refreshMenu(getCurrentMeta()); });

// The preview answered who can see the post: relabel
document.addEventListener('vp-shareable', () => refreshPrimary());

/** The one Services request for "is Bluesky ready?" (null until asked). */
let blueskyLoad = null;

/** Ask Services once whether Bluesky is ready, then relabel the button. */
function loadBlueskyReady() {
  blueskyKnown = false;
  blueskyLoad = (async () => {
    try { blueskyKnown = blueskyReady(await api.getServices()); } catch { /* not ready: plain Publish */ }
    refreshPrimary();
  })();
  return blueskyLoad;
}

/** The post's Bluesky shares ([] when they cannot be read). */
async function sharesOf(docId) {
  try { return (await api.getDocumentShares(docId)).shares || []; } catch { return []; }
}

/**
 * What to send as `share` for this action; `go: false` when the owner backed out of the panel.
 * A long post's first Publish asks (Nothing / Link card / Thread); a short post goes by its button;
 * Update of a sent short post sends `short` again (the 5-minute edit).
 */
async function chooseShare(action, docId) {
  const meta = getCurrentMeta();
  if (action === 'update') {
    const shares = await sharesOf(docId);
    // No longer public: the article record goes; ask, as Unpublish does, about the card or thread.
    if (asksDeleteOnUpdate({ meta, shares, shareable: getShareable() })) {
      const { ask, box } = updateDeleteAsk(meta.title || 'Untitled');
      const go = await els.confirm.ask(ask);
      return { go, share: null, deleteBluesky: box.checked() };
    }
    return { go: true, share: isShortPost(meta) ? updateShare({ meta, shares }) : null };
  }
  if (action !== 'publish' || !SITE) return { go: true, share: null };
  if (isShortPost(meta)) return { go: true, share: publishShare({ short: true, label: els.primary.textContent }) };
  if (blueskyLoad) await blueskyLoad;
  if (!(await offerShare({ api, docId, meta, ready: blueskyKnown === true, access: meta.access }))) return { go: true, share: null };
  const choice = createShareChoice({ api, docId, access: meta.access });
  const go = await els.confirm.ask({
    heading: `Publish "${meta.title || 'Untitled'}"?`,
    body: 'It goes on your site. You can also share it to Bluesky.',
    confirm: 'Publish',
    tone: 'primary',
    extra: choice.el,
  });
  const picked = choice.state();
  return { go, share: picked.kind === 'none' ? null : picked };
}

/** Ask the server whether the opened post has saved edits that are not live yet (survives a reload). */
async function loadHeld(docId) {
  const meta = getCurrentMeta();
  if (!docId || meta?.status !== 'published') return;
  let state = null;
  try { state = await api.getDocumentState(docId); } catch { return; }
  if (getCurrentDocId() !== docId || !heldOnLoad(getCurrentMeta(), state, liveState)) return;
  setHeld(true);
}

/** The open post's edits are on the live site now (or committed for it). */
function editsApplied() {
  setHeld(false);
}

/**
 * Publish, Update or Unpublish the open post.
 * @param {'publish'|'update'|'unpublish'} action
 * @param {{ deleteBluesky?: boolean }} [options] - Unpublish: whether to delete the sent Bluesky posts
 */
async function runAction(action, { deleteBluesky } = {}) {
  if (busy) return;
  busy = true;
  els.primary.disabled = true;
  clearNotice();
  cancelLive();
  try {
    // Save first (creates a new post; stops on a conflict or a rejected save)
    // Publish / Update ask again about a page Vanilla Press didn't make at a held address
    if (!(await saveDocument({ askAgain: action !== 'unpublish' }))) {
      const what = { publish: 'published', update: 'updated', unpublish: 'unpublished' }[action];
      notify('error', `Not ${what}: the post is not saved`);
      return;
    }
    const docId = getCurrentDocId();
    const savesAtAction = saveCount;
    const chosen = await chooseShare(action, docId);
    if (!chosen.go) return notify('info', action === 'update' ? 'Not updated' : 'Not published');
    pendingText = actionPendingText(action);
    refreshPrimary();
    let result;
    try {
      const call = { publish: api.publishDocument, update: api.updatePost, unpublish: api.unpublishDocument }[action];
      const opts = { share: chosen.share, deleteBluesky: chosen.deleteBluesky ?? deleteBluesky };
      /**
       * Call once; when Bluesky did not take a short post, ask whether to publish anyway (and send it later);
       * when a page Vanilla Press didn't make is at the address, ask whether to replace it (TAKE_OVER_DECLINED: no).
       */
      const attempt = (extra) => withTakeOver((more) => attemptOnce({ ...extra, ...more }), (q) => els.confirm.ask(q));
      const attemptOnce = async (extra) => {
        try {
          return await call.call(api, docId, { ...opts, ...extra });
        } catch (err) {
          if (action === 'update' && err?.status === 409 && err.data?.error === 'bluesky') {
            return { bluesky409: err.data.message };
          }
          if (!asksPublishAnyway({ action, err, share: extra.share || opts.share })) throw err;
          if (!(await els.confirm.ask(failureAsk(String(err.data.message || 'it could not be sent').replace(/\.+$/, ''))))) return null;
          return attempt({ ...extra, share: { kind: 'short', later: true } });
        }
      };
      const notDone = () => notify('info', action === 'update' ? 'Not updated' : 'Not published');
      try {
        result = await attempt({});
        if (result === TAKE_OVER_DECLINED) return notDone();
        if (result?.bluesky409 !== undefined) return notify('error', updateRefusedLine(result.bluesky409));
        if (result === null) return notify('warn', 'Not published: the post stays a draft');
      } catch (err) {
        // Media more restricted than the post: nothing was done; go on only if the owner confirms.
        const warnings = err?.status === 409 ? err.data?.accessWarnings : null;
        if (!Array.isArray(warnings) || !warnings.length) throw err;
        if (!(await els.confirm.ask(accessWarningText(warnings, action)))) return notDone();
        result = await attempt({ confirmAccessWarnings: true });
        if (result === TAKE_OVER_DECLINED) return notDone();
        if (result?.bluesky409 !== undefined) return notify('error', updateRefusedLine(result.bluesky409));
        if (result === null) return notify('warn', 'Not published: the post stays a draft');
      }
    } catch (err) {
      return await showPublishError(err, action, docId, savesAtAction);
    }
    const after = afterAction(savesAtAction, saveCount);
    if (after.clearHeld) editsApplied();
    // The server changed status (and published date): load it back
    await loadDocument(docId);
    document.querySelector('doc-browser')?.refresh();
    // Item cards that will show nothing: the post is out; the outcome's message carries the note
    const cardNote = action !== 'unpublish' && result.cardWarnings?.length ? cardWarningText(result.cardWarnings, action) : null;
    const finish = (tone, text, extra = {}) => notify(...withCards(tone, text, extra, cardNote));

    if (result.status === 'saved') {
      // Committed on this computer, not pushed: red until a later push (the next backup) goes through
      setGitHub('not-pushed');
      return finish('warn', 'Saved (not connected to GitHub)');
    }
    if (action === 'unpublish') return result.blueskyNotDeleted ? finish('warn', NOT_DELETED_LINE) : finish('done', 'Unpublished');
    if (action === 'update' && result.blueskyNotDeleted) return finish('warn', NOT_DELETED_UPDATE_LINE);
    // A friends or private post is not on the public URL: there is nothing to poll.
    if (result.restricted) return finish('done', restrictedDoneText(action, result.access));
    const note = result.blueskyNotEdited ? NOT_EDITED_LINE : '';
    if (!result.url) {
      if (note) return finish('warn', note);
      const done = action === 'update' ? 'Updated' : 'Published';
      return finish('done', `${done} and pushed (set siteUrl to check when it is live)`);
    }
    if (!after.watchLive) {
      // An edit saved while this ran is not in it: Live would be wrong for what you see.
      return finish('warn', `${action === 'update' ? 'Updated' : 'Published'}; your newest edits are not live yet: click Update`);
    }
    watchLive(docId, result.url, action, note, cardNote);
  } finally {
    busy = false;
    pendingText = '';
    refreshPrimary();
  }
}

/**
 * Show a failed publish/update/unpublish. When only the push failed, the
 * change is already applied (committed) on this computer: reload the post so
 * the buttons and settings match what is stored. Never starts the live poll.
 * @param {Error & { status?: number, data?: Object }} err
 * @param {'publish'|'update'|'unpublish'} action
 * @param {string} docId
 * @param {number} savesAtAction - the real-save count when the action started
 */
async function showPublishError(err, action, docId, savesAtAction) {
  const failure = publishFailure(err, action);
  if (failure.reload) {
    setGitHub('not-pushed'); // applied on this computer, but the push failed
    if (afterAction(savesAtAction, saveCount).clearHeld) editsApplied();
    await loadDocument(docId);
    document.querySelector('doc-browser')?.refresh();
  }
  const { tone, text, details } = publishFailureNotice(failure, action);
  notify(tone, text, details ? { details } : {});
}

/**
 * Poll the live check every 10 s for up to 300 s, showing the result in the
 * strip (an info message until then; a friends or private post ends at once,
 * not checked live). Opening another post, or saving an edit to this one,
 * cancels it.
 */
function watchLive(docId, url, action, note = '', cardNote = null) {
  const token = live.start(docId);
  const started = Date.now();
  const finish = (tone, text, extra = {}) => notify(...withCards(tone, text, { key: LIVE_NOTICE_KEY, ...extra }, cardNote));
  finish('info', `${actionPendingText(action)} Pushed to GitHub; waiting for the site to update`);
  const tick = async () => {
    liveTimer = null;
    if (!live.current(token)) return;
    try {
      const res = await api.getLive(docId);
      if (!live.current(token)) return;
      if (res.restricted) return finish('done', restrictedDoneText(action, res.access));
      if (res.live) return finish('done', note ? `${note} Live` : 'Live', { link: res.url || url });
      if (!res.url && !url) return finish('done', 'Pushed (set siteUrl to check when it is live)');
    } catch { /* try again */ }
    if (Date.now() - started >= LIVE_POLL_FOR_MS) return finish('warn', 'Still deploying, check Cloudflare');
    liveTimer = setTimeout(tick, LIVE_POLL_MS);
  };
  tick();
}

// --- Primary button and the "⋯" menu ---

/**
 * Before Publish or Update: when an image in the post has no alt text (and
 * its file is not marked decorative), ask. Without the media list, go ahead.
 * Used by the header's primary button and by `vp serve`'s panel Publish.
 * @param {'publish'|'update'} action
 * @param {HTMLElement} [returnFocus] - focused on Cancel (the header's primary button by default)
 * @returns {Promise<boolean>} whether to go on
 */
export async function altCheckPasses(action, returnFocus) {
  const doc = getEditorDoc();
  const confirm = els?.confirm || document.querySelector('confirm-panel[data-confirm]');
  if (!doc || !confirm) return true;
  let library;
  try {
    library = await api.listMedia();
  } catch {
    return true;
  }
  // A non-array answer counts as no list (altWarnings gives none): never a false warning
  // The regions' images are published too (every non-empty region is written)
  const warnings = altWarnings([...toBlockAst(doc), ...Object.values(toRegionsAst(doc)).flat()], library);
  if (!warnings.length) return true;
  const go = await confirm.ask(altWarningText(warnings, action));
  if (!go) (returnFocus || els?.primary)?.focus();
  return go;
}

let checking = false;

/** The header's primary button: Publish or Update in the app; in vp serve the meta panel's publish toggle (or a plain save for a published post). */
async function onPrimary() {
  if (busy || checking) return;
  const { action } = primaryAction(getCurrentMeta(), liveState);
  if (!action) return; // Live ✓: nothing to do
  checking = true;
  let go;
  try { go = await altCheckPasses(action); } finally { checking = false; }
  if (!go) return;
  if (SITE) return runAction(action);
  // Already checked: the panel's toggle must not ask again
  if (action === 'publish') return document.querySelector('meta-panel')?.togglePublish({ altChecked: true });
  return saveDocument({ askAgain: true }); // a published post's edits already sync when saved
}

/**
 * A "⋯" menu item was chosen.
 * @param {'export'|'ast'|'live'|'delete'|'unpublish'} id
 */
async function onMore(id) {
  const meta = getCurrentMeta();
  switch (id) {
    case 'export': return exportDocument();
    case 'update-anyway': {
      if (busy || checking) return;
      checking = true;
      let go;
      try { go = await altCheckPasses('update'); } finally { checking = false; }
      return go ? runAction('update') : undefined;
    }
    case 'ast':
      // The block tree takes the panel's place. A hidden panel opens (not
      // remembered) on the tree, even if the tree was left open in it; a
      // shown panel switches between the tree and the settings.
      if (shell.classList.contains('settings-hidden')) {
        setSettingsHidden(false, false);
        return shell.toggleInspector(true);
      }
      return shell.toggleInspector();
    case 'live': {
      await siteInfoLoaded;
      const url = liveUrl(meta);
      if (url) window.open(url, '_blank', 'noopener');
      return;
    }
    case 'copy': {
      await siteInfoLoaded;
      const url = liveUrl(meta);
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        notify('done', 'Link copied');
      } catch (err) {
        notify('error', `Could not copy the link: ${err?.message || 'the clipboard is not available'}`);
      }
      return;
    }
    case 'unpublish': {
      // The confirmation names the live URL, which needs the site's address
      await siteInfoLoaded;
      const text = confirmText('unpublish', { title: meta.title || 'Untitled', liveUrl: liveUrl(meta), short: isShortPost(meta), noun: docNoun(meta, collections) });
      // A post with sent Bluesky posts offers to delete them too (ticked)
      const sent = hasSent(await sharesOf(getCurrentDocId()));
      const box = sent ? deleteChoice() : null;
      if (await els.confirm.ask(box ? { ...text, extra: box.el } : text)) runAction('unpublish', sent ? { deleteBluesky: box.checked() } : {});
      return;
    }
    case 'delete':
      if (await els.confirm.ask(confirmText('delete', { title: meta.title || 'Untitled', liveUrl: null, short: isShortPost(meta), noun: docNoun(meta, collections) }))) deleteCurrent();
      return;
    default:
  }
}

/** Delete the open post (the server refuses a published one: its text is shown), then leave the editor. */
async function deleteCurrent() {
  const docId = getCurrentDocId();
  if (!docId || docId === 'doc_new') return notify('error', 'This post is not saved yet');
  clearNotice();
  try {
    await deleteDoc(docId);
  } catch (err) {
    return notify('error', err.message);
  }
  if (SITE) {
    window.location.href = els.back.href;
    return;
  }
  document.querySelector('doc-browser')?.refresh();
  notify('done', 'Deleted');
}

// --- Preview ---

async function preview() {
  clearNotice();
  // Open the tab now (still inside the click, so it is not blocked as a
  // popup), then point it at the page once it is built.
  const tab = window.open('about:blank', '_blank');
  try {
    if (tab) {
      tab.document.title = 'Building preview…';
      tab.document.body.textContent = 'Building the preview…';
    }
  } catch { /* another origin: leave it blank */ }
  const fail = (text) => {
    tab?.close();
    notify('error', text);
  };
  if (!(await saveDocument())) return fail('Preview needs the post saved first');
  // Pending text goes to the strip (info); the Preview button keeps its label
  notify('info', 'Building preview…', { key: PREVIEW_KEY });
  let result;
  try {
    result = await api.previewDocument(getCurrentDocId());
  } catch (err) {
    return fail(err.message);
  }
  if (!result.ok) {
    const last = String(result.log || '').trim().split('\n').filter(Boolean).pop() || 'the build failed';
    return fail(`Preview failed: ${last}`);
  }
  clearNotice(PREVIEW_KEY);
  if (tab) tab.location.href = result.url;
  else window.open(result.url, '_blank');
}
