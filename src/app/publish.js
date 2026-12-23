/**
 * Publish, Update and Unpublish: take a post (or its latest edits) all the
 * way live (save, sync, build check, commit, push; hosting deploys from the
 * pushed repo), and check whether the deployed page matches the page built.
 * Each stages the backup paths plus that one post's pages, never another's.
 *
 * @module app/publish
 */

import { mediaAltLookup } from '../media/alt-lookup.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDocument, saveDocument } from '../store/content.js';
import { syncDocument, NotOurPageError, takeOverQuestion, sameUrlPage } from '../sync/to-site.js';

export { takeOverQuestion };
import { pageAddressProblem } from '../sync/page-addresses.js';
import { readVpId } from '../sync/front-matter.js';
import { preflightSave } from '../sync/site-files.js';
import { outputPaths, postUrlPath } from '../sync/paths.js';
import {
  GitNotConnectedError, GitConflictError, GitStashConflictError, readHead as gitReadHead,
} from '../git/git.js';
import { BACKUP_PATHS, THEME_PATHS, FEED_SNAPSHOT_PATHS, SYNDICATION_PATHS, postPages } from './site-git.js';
import { sharesForDoc } from '../bluesky/shares.js';
import { articleText } from '../bluesky/compose.js';
import { archivedBlueskyDid, hasArchivedBluesky, MARK_FIRST, SAVE_ID_FIRST } from '../bluesky/account.js';
import {
  BlueskySendError, SHARE_KINDS, ONLY_PUBLIC, activeShare, shortPostStep, longPostStep, unpublishStep, recordSyndication,
  waitingLongShare, refreshLongShare, refreshArticle, sweepDocuments,
} from './publish-bluesky.js';

export { BlueskySendError };
import {
  refreshThemeSetting, snapshotFile, restoreFile, themeSettingFile, commitWithTheme, themeConflictResolver,
} from './site-theme.js';
import { componentTags } from './components.js';
import { mediaRefs } from '../media/usage.js';
import { mediaAccessWarnings } from '../access/media-warnings.js';
import { itemCardWarnings } from '../catalogs/cards.js';
import { isMissing } from '../sync/media-library.js';
import { sectionAccess, documentAccess } from '../sync/section-access.js';
import { publishedFingerprint } from './published-fingerprint.js';

/** The site's build failed; `log` is the tail of its output. */
export class BuildError extends Error {
  constructor(log) {
    super('Build failed');
    this.name = 'BuildError';
    this.log = log;
  }
}

/** The document is missing (`status` 404) or its save was refused (`status`, `body` from preflightSave). */
export class PublishRejectedError extends Error {
  constructor(status, body) {
    super(body.error || 'Not saved');
    this.name = 'PublishRejectedError';
    this.status = status;
    this.body = body;
  }
}

/**
 * Install the site's packages if needed and run its build; never throws.
 * @param {import('../workspace/workspace.js').Workspace} ws
 * @param {{ ensureInstalled: Function, runBuild: Function }} deps
 * @returns {Promise<{ ok: boolean, log: string }>}
 */
export async function buildCheck(ws, deps) {
  try {
    await deps.ensureInstalled(ws.siteDir);
    return await deps.runBuild(ws.siteDir);
  } catch (err) {
    return { ok: false, log: err.message };
  }
}

/**
 * The response for an error a publish action throws: a refused publish (its own
 * status and body), a failed build (422), a git conflict (409), another git
 * failure (502), a Bluesky send that failed (409 `{ error: 'bluesky', message, shareId }`); null for anything unexpected.
 * @param {unknown} err
 * @returns {{ status: number, body: Object }|null}
 */
export function publishErrorResponse(err) {
  if (err instanceof PublishRejectedError) return { status: err.status, body: err.body };
  if (err instanceof BlueskySendError) return { status: 409, body: { error: 'bluesky', message: err.message, shareId: err.shareId } };
  if (err instanceof BuildError) return { status: 422, body: { error: 'Build failed', log: err.log } };
  if (err instanceof GitConflictError || err instanceof GitStashConflictError) {
    return { status: 409, body: { error: err.message, files: err.files } };
  }
  if (err?.name?.startsWith('Git')) return { status: 502, body: { error: err.message } };
  return null;
}

/**
 * `siteUrl` from `<site>/config/data.js` (imported fresh), or null. The file may
 * export an object or, as Cook allows, a (possibly async) function returning
 * one. A function whose source gives siteUrl as one plain string is not run: a
 * site's data function may fetch and write files (snapshots) on each call.
 * Otherwise it is called with no arguments, as Cook calls it.
 * @param {string} siteDir
 * @returns {Promise<string|null>}
 */
export async function readSiteUrl(siteDir) {
  const file = join(siteDir, 'config', 'data.js');
  if (!existsSync(file)) return null;
  const valid = (url) => (typeof url === 'string' && url ? url : null);
  try {
    const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}-${Math.random()}`);
    const exported = mod.default ?? mod;
    if (typeof exported !== 'function') return valid(exported?.siteUrl);
    const literals = [...readFileSync(file, 'utf8').matchAll(/\bsiteUrl\s*:\s*(['"`])(https?:\/\/[^'"`\s$]+)\1/g)];
    if (literals.length === 1) return literals[0][2];
    const data = await exported();
    return valid(data?.siteUrl);
  } catch {
    return null;
  }
}

/**
 * The site as its standard.site publication names it: `url` (readSiteUrl),
 * `name` (siteTitle, else the url's host) and `description` (siteDescription),
 * from `<site>/config/data.js`, or null when there is no siteUrl. A data
 * function is never run for the name or description: they are read from an
 * exported object, or from the function's source when it gives each as one
 * plain string.
 * @param {string} siteDir
 * @returns {Promise<{ url: string, name: string, description?: string }|null>}
 */
export async function readSiteInfo(siteDir) {
  const url = await readSiteUrl(siteDir);
  if (!url) return null;
  const file = join(siteDir, 'config', 'data.js');
  const fields = {};
  try {
    const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}-${Math.random()}`);
    const exported = mod.default ?? mod;
    if (typeof exported !== 'function') Object.assign(fields, exported);
    else {
      const source = readFileSync(file, 'utf8');
      for (const key of ['siteTitle', 'siteDescription']) {
        const literals = [...source.matchAll(new RegExp(`\\b${key}\\s*:\\s*(['"])([^'"\\\\\\n]*)\\1`, 'g'))];
        if (literals.length === 1) fields[key] = literals[0][2];
      }
    }
  } catch { /* the url alone */ }
  const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  let host = url;
  try { host = new URL(url).host; } catch { /* keep the url */ }
  const description = text(fields.siteDescription);
  return { url, name: text(fields.siteTitle) || host, ...(description ? { description } : {}) };
}

/**
 * What a shared post's standard.site records say (sender `Article`): the site
 * from its config, the post, its page path and its plain text. Null when the
 * site has no siteUrl.
 * @param {string} siteDir
 * @param {Object} doc
 * @param {Object} collectionsConfig
 * @returns {Promise<import('../bluesky/sender.js').Article|null>}
 */
export async function shareArticle(siteDir, doc, collectionsConfig) {
  const site = await readSiteInfo(siteDir);
  if (!site) return null;
  return { siteDir, site, doc, pagePath: postUrlPath(doc, collectionsConfig), text: articleText(doc.blocks || []).text };
}

/**
 * A page's visible text: scripts, styles, comments and tags removed, whitespace collapsed.
 * @param {string} html
 * @returns {string}
 */
export function normalizeText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when `url` answers 200 and its text equals `expectedText`'s.
 * @param {{ url: string, expectedText: string, fetch?: typeof fetch }} options
 * @returns {Promise<boolean>}
 */
export async function checkLive({ url, expectedText, fetch: fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(url, { cache: 'no-store', redirect: 'follow' });
    if (res.status !== 200) return false;
    return normalizeText(await res.text()) === normalizeText(expectedText);
  } catch {
    return false;
  }
}

/**
 * The public URL of a document's page, or null without a siteUrl.
 * @param {string|null} siteUrl
 * @param {Object} doc
 * @param {Object} collectionsConfig
 */
export function publicUrl(siteUrl, doc, collectionsConfig) {
  return siteUrl ? siteUrl.replace(/\/+$/, '') + postUrlPath(doc, collectionsConfig) : null;
}

/**
 * The text of the locally built page for a document, or null: `dist<postUrlPath>index.html`
 * for a public post; a friends or private post (its own level or its section's,
 * documentAccess) exists only in that level's tree, `dist/_l/<level><postUrlPath>index.html`.
 * @param {string} siteDir
 * @param {Object} doc
 * @param {Object} collectionsConfig
 * @returns {string|null}
 */
export function builtPage(siteDir, doc, collectionsConfig) {
  const access = documentAccess(siteDir, doc?.meta);
  const tree = access === 'public' ? ['dist'] : ['dist', '_l', access];
  const file = join(siteDir, ...tree, ...postUrlPath(doc, collectionsConfig).split('/').filter(Boolean), 'index.html');
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Publish, update or unpublish a document: save and sync the status change,
 * run the site's build (on failure the previous version is restored and
 * re-synced), commit the backup paths plus this post's pages (postPages),
 * push. Publish/Update also refresh config/theme.json (created when the post
 * has its own theme and the site has none, R4; restored on a failed build)
 * and commit THEME_PATHS (R3); the commit that first adds theme.json drops
 * the legacy vp.json `theme` key. Publishing an already-published post is an Update: it keeps the
 * `published` date and the commit says `Update: <title>`.
 * @param {{
 *   site?: Object,
 *   ws: import('../workspace/workspace.js').Workspace,
 *   db: import('better-sqlite3').Database,
 *   docId: string,
 *   publish: boolean,
 *   update?: boolean,
 *   deps: {
 *     ensureInstalled: Function, runBuild: Function,
 *     commitPaths: Function, push: Function, gitStatus: Function,
 *     changedSinceHead: Function, readHead: Function, hasHead: Function,
 *     collectionsConfig?: Object, readSiteUrl?: Function,
 *     components?: () => Map<string, Object>,
 *   },
 * }} options - publish/update refuse (422) a post with no title;
 *   update: refuse (422) unless the post is already published;
 *   share: Bluesky, publish/update only: `{ kind: 'none'|'short'|'card'|'thread', text?, later? }`. Any kind
 *   but none refuses (400) a friends or private post. short (notes only): sent after the build check and
 *   before the commit; a failure reverts the status change and throws BlueskySendError (nothing committed);
 *   later: true publishes and keeps the share for Not sent yet. card/thread: a share is reserved (unless
 *   the post has one), its uris committed, and it is handed to `deps.bluesky.runner` with the live-check
 *   url and expectedText. An Update of a sent short post edits it (edits on, once, within 5 minutes,
 *   same number of parts), else the result has `blueskyNotEdited: true`;
 *   deleteBluesky (unpublish: default true; update: default false, only true deletes): delete the post's
 *   sent Bluesky posts (status deleted);
 *   shares that sent nothing are dropped either way; the result has `blueskyNotDeleted: true` when a delete failed;
 *   the same for an Update of a post with a link card or thread that is no longer public (its own level or its section's),
 *   except a share whose article record is deleted already (its posts stay; the editor asks nothing then);
 *   deps.bluesky: { openClient, readMedia, editsEnabled: () => boolean, runner? }; without it nothing goes to Bluesky.
 *   A shared post's article record (standard.site) is rewritten on Publish/Update of the public post (refreshArticle),
 *   and every Publish/Update/Unpublish deletes the records of posts that are gone or no longer public, or whose
 *   share was deleted or dropped (sweepDocuments); a Bluesky failure there only warns.
 *   data/syndication.json is rebuilt from the shares and committed (SYNDICATION_PATHS);
 *   takeOver: publish/update of a page may replace a page Vanilla Press didn't write at its address (or its
 *   `src/<address>.html`, sameUrlPage, which is then removed); without it such a page refuses (409, body
 *   `{ error: takeOverQuestion(url), code: 'take-over', url }`) before anything is written. Any other collection
 *   ignores takeOver and refuses a hand-written file at its target (422).
 *   A page whose address is invalid, reserved or another page's (pageAddressProblem) refuses publish/update (400);
 *   confirmAccessWarnings: publish/update of a post that uses media more restricted than the post
 *   refuse (409, body `accessWarnings`: [{ filename, access }]), before saving or building, until true;
 *   deps.components: the components on for the site; publish/update refuse (422), before
 *   saving or building, a post that uses a component not in it, or one whose descriptor
 *   has `loadsOnLiveSite: false` (R14); publish/update also refuse (422), before building,
 *   a post that refers to a `/media/` file missing from `ws.mediaDir` (M13)
 * @returns {Promise<{ status: 'pushed'|'saved', url: string|null, sha: string|null, rebased: boolean,
 *   kind: 'publish'|'update'|'unpublish', expectedText: string|null,
 *   restricted?: true, access?: 'friends'|'private' }>}
 *   restricted, access (publish/update of a friends or private post only; its own level or its
 *   section's): the page is not on the public URL, so there is no live check;
 *   rebased: the push rebased onto commits from elsewhere (the caller re-syncs the store);
 *   cardWarnings (only when any; publish/update): [{ catalog, item, reason: 'missing'|'draft'|'higher-level' }], non-blocking;
 *   themeFromElsewhere (only when true): another computer changed the theme files, GitHub's were kept;
 *   expectedText: the page this build made (publish/update), for the live check
 * @throws {BuildError|PublishRejectedError|Error} git errors propagate (GitConflictError, ...)
 */
export async function setPublished({
  ws, db, docId, publish, update = false, confirmAccessWarnings = false, takeOver = false, share: shareRequest = null,
  deleteBluesky: deleteAnswer, deps,
}) {
  const collectionsConfig = deps.collectionsConfig || {};
  const previous = getDocument(db, docId);
  if (!previous) throw new PublishRejectedError(404, { error: 'Document not found' });
  const wasPublished = previous.meta.status === 'published';
  if (update && !wasPublished) throw new PublishRejectedError(422, { error: 'This post is not published: use Publish' });
  const kind = !publish ? 'unpublish' : wasPublished ? 'update' : 'publish';
  // Unpublish deletes the sent Bluesky posts unless told not to; an Update only when the owner said so.
  const deleteBluesky = kind === 'update' ? deleteAnswer === true : deleteAnswer !== false;
  // Bluesky (publish/update only): a public post, from the account the site archives.
  let shareKind = publish ? (shareRequest && shareRequest.kind) || 'none' : 'none';
  let skippedShare = false;
  const later = Boolean(shareRequest && shareRequest.later);
  const bsky = deps.bluesky || null;
  let did = null;
  let shareSiteUrl = null;
  if (!SHARE_KINDS.has(shareKind)) throw new PublishRejectedError(400, { error: 'Choose none, short, card or thread for Bluesky.' });
  if (shareKind === 'short' && kind === 'update' && documentAccess(ws.siteDir, previous.meta) !== 'public') {
    // The post is no longer public: Update goes on, and the post on Bluesky stays as it was sent.
    shareKind = 'none';
    skippedShare = true;
  }
  if (shareKind !== 'none') {
    if (documentAccess(ws.siteDir, previous.meta) !== 'public') throw new PublishRejectedError(400, { error: ONLY_PUBLIC });
    if (shareKind === 'short' && previous.meta.collection !== 'notes') {
      throw new PublishRejectedError(400, { error: 'Only a short post goes to Bluesky as a post. Share a link card or a thread instead.' });
    }
    if (!bsky) throw new PublishRejectedError(400, { error: 'Bluesky is not set up here.' });
    did = archivedBlueskyDid(ws.siteDir);
    if (!did) throw new PublishRejectedError(400, { error: hasArchivedBluesky(ws.siteDir) ? SAVE_ID_FIRST : MARK_FIRST });
    if (shareKind !== 'short') {
      shareSiteUrl = await (deps.readSiteUrl || readSiteUrl)(ws.siteDir);
      if (!shareSiteUrl) throw new PublishRejectedError(422, { error: 'Add siteUrl to config/data.js, so the post on Bluesky can link to the page.' });
    }
  }

  // A short post (notes collection) has no title.
  if (publish && previous.meta.collection !== 'notes' && !String(previous.meta.title ?? '').trim()) {
    throw new PublishRejectedError(422, { error: 'Give the post a title before publishing.' });
  }
  // A page's address may have become reserved (or taken) since it was saved.
  if (publish) {
    const addressError = pageAddressProblem(ws.siteDir, db, previous, collectionsConfig);
    if (addressError) throw new PublishRejectedError(400, { error: addressError });
  }
  if (publish && deps.components) {
    const on = deps.components();
    const off = [...componentTags(previous)].find((tag) => !on.has(tag));
    if (off) {
      throw new PublishRejectedError(422, {
        error: `This post uses <${off}>, which is not on for this site. Turn it on under Components, or remove it from the post.`,
      });
    }
    // On, but Cook won't load it on the live site (R14): the page would show it inert.
    const dead = [...componentTags(previous)].map((tag) => on.get(tag)).find((d) => d.loadsOnLiveSite === false);
    if (dead) {
      throw new PublishRejectedError(422, {
        error: `This post uses <${dead.tag}>, which won't load on the live site: ${dead.liveSiteNote}. Remove it from the post to publish now.`,
      });
    }
  }

  // A published page showing a broken file (M13): refuse before saving or building.
  if (publish) {
    const missing = [...mediaRefs(previous)].filter((file) => isMissing(ws.mediaDir, file));
    if (missing.length) {
      throw new PublishRejectedError(422, {
        error: `This post uses files missing from src/media: ${missing.join(', ')}. Remove them or add the files, then publish.`,
      });
    }
  }

  // Media more restricted than the page would be left out of the public build: ask first.
  if (publish && !confirmAccessWarnings) {
    const accessWarnings = mediaAccessWarnings(previous, db.prepare('SELECT filename, access FROM media').all(), {
      sectionAccess: sectionAccess(ws.siteDir, previous.meta.section),
    });
    if (accessWarnings.length) {
      throw new PublishRejectedError(409, {
        error: `This post uses media that is more restricted than the post: ${accessWarnings.map((w) => `${w.filename} (${w.access})`).join(', ')}. Confirm to publish anyway.`,
        accessWarnings,
      });
    }
  }

  // 1. Save the status change and sync it.
  const now = new Date().toISOString();
  const meta = { ...previous.meta, status: publish ? 'published' : 'draft', updated: now };
  if (publish && !meta.published) meta.published = now;
  const candidate = { ...previous, meta };
  if (publish) meta.published_fingerprint = publishedFingerprint(candidate);
  else delete meta.published_fingerprint;
  // Only a page asks before replacing a page Vanilla Press didn't write (as its save does);
  // any other collection refuses such a file (422) and never takes it over.
  const isPage = candidate.meta.collection === 'pages';
  const pageTakeOver = publish && takeOver && isPage;
  let problem;
  try {
    problem = preflightSave(ws, db, candidate, collectionsConfig, { takeOver: pageTakeOver, throwNotOurPage: isPage });
  } catch (err) {
    // A page Vanilla Press didn't write is at this address: ask before replacing it.
    if (!(err instanceof NotOurPageError)) throw err;
    throw new PublishRejectedError(409, { error: takeOverQuestion(err.url), code: 'take-over', url: err.url });
  }
  if (problem) {
    const { status, ...body } = problem;
    throw new PublishRejectedError(status, body);
  }
  // The pages a take over replaces (the target, and a `src/<address>.html` at the same URL),
  // kept to put back if the publish is reverted.
  const takenOver = pageTakeOver
    ? [outputPaths(candidate, collectionsConfig).html, sameUrlPage(candidate, collectionsConfig)].filter(Boolean) : [];
  const replaced = takenOver
    .map((rel) => ({ file: join(ws.siteDir, rel), bytes: snapshotFile(join(ws.siteDir, rel)) }))
    .filter(({ bytes }) => bytes && readVpId(bytes.toString('utf8')) !== docId);
  const saved = saveDocument(db, candidate);
  syncDocument(ws, saved, { mediaAlt: mediaAltLookup(db), collectionsConfig, previousDoc: previous, takeOver: pageTakeOver });

  // The theme goes live with the post (R3): refresh theme.json's files from the site as it
  // is (a post with its own theme opts the site in, R4). A failed build puts it back.
  const settingFile = themeSettingFile(ws);
  const carriesTheme = publish && (Boolean(previous.meta.theme) || existsSync(settingFile));
  const settingBefore = carriesTheme ? snapshotFile(settingFile) : null;

  // 2. Build check; on failure put the previous version back.
  const runCheck = () => buildCheck(ws, deps);
  let build;
  try {
    if (carriesTheme) refreshThemeSetting(ws, { create: Boolean(previous.meta.theme) });
    build = await runCheck();
  } catch (err) {
    build = { ok: false, log: `Couldn't write config/theme.json: ${err.message}` };
  }
  // The build may have vendored the site's VB copy (R5): refresh again, and build
  // once more when that changed theme.json, so the commit and the build agree.
  if (build.ok && carriesTheme) {
    const built = snapshotFile(settingFile);
    try {
      refreshThemeSetting(ws);
    } catch (err) {
      build = { ok: false, log: `Couldn't write config/theme.json: ${err.message}` };
    }
    const refreshed = snapshotFile(settingFile);
    const same = built === null ? refreshed === null : refreshed !== null && built.equals(refreshed);
    if (build.ok && !same) build = await runCheck();
  }
  // Revert only the status change on the current stored version: an edit
  // saved meanwhile is kept. `updated` goes back only if nothing else touched the doc.
  const revertStatus = () => {
    const current = getDocument(db, docId) || saved;
    const revert = {
      ...current.meta,
      status: previous.meta.status,
      published: previous.meta.published,
      updated: current.meta.updated === saved.meta.updated ? previous.meta.updated : current.meta.updated,
    };
    if (previous.meta.published_fingerprint) revert.published_fingerprint = previous.meta.published_fingerprint;
    else delete revert.published_fingerprint;
    const restored = saveDocument(db, { ...current, meta: revert });
    syncDocument(ws, restored, { mediaAlt: mediaAltLookup(db), collectionsConfig, previousDoc: current });
    // The pages this publish took over come back (git has them too, but the working copy should not lose them).
    for (const { file, bytes } of replaced) if (!existsSync(file)) restoreFile(file, bytes);
  };
  if (!build.ok) {
    revertStatus();
    if (carriesTheme) restoreFile(settingFile, settingBefore);
    throw new BuildError(build.log);
  }

  // The page this build made, read now: Preview's dev server may rebuild dist later.
  const expectedText = publish ? builtPage(ws.siteDir, saved, collectionsConfig) : null;

  // 2b. Bluesky, before the commit: a short post is sent now (a failure commits nothing);
  // a link card or thread is reserved, so its uris go into the commit.
  const shares = bsky ? sharesForDoc(db, docId) : [];
  let shared = null;
  let armShare = false;
  let blueskyNotEdited = skippedShare;
  let blueskyNotDeleted = false;
  try {
    if (shareKind === 'short') {
      const step = await shortPostStep({ db, doc: saved, shares, did, later, bsky, kind });
      shared = step.share;
      blueskyNotEdited = kind === 'update' && Boolean(step.notEdited);
    } else if (shareKind === 'card' || shareKind === 'thread') {
      const step = await longPostStep({
        db, doc: saved, shares, did, kind: shareKind, text: shareRequest.text, later, bsky,
        pageUrl: publicUrl(shareSiteUrl, saved, collectionsConfig),
      });
      shared = step.share;
      armShare = step.arm;
    } else if (kind === 'update' && documentAccess(ws.siteDir, saved.meta) !== 'public' && activeShare(shares, ['card', 'thread'])) {
      // No longer public: its card or thread goes as on Unpublish (the owner's answer, deleteBluesky);
      // its article record goes either way (sweepDocuments, below). A share whose record is gone
      // already was decided before (or never asked about: its section changed): its posts stay.
      const long = shares.filter((s) => (s.kind === 'card' || s.kind === 'thread') && s.docStatus !== 'deleted');
      if (long.length) blueskyNotDeleted = (await unpublishStep({ db, shares: long, deleteBluesky, bsky })).notDeleted;
    } else if (kind === 'update') {
      // not chosen in the Publish panel: a sent short post is left as it is
      if (activeShare(shares, ['short'])?.status === 'sent') blueskyNotEdited = true;
      // A card or thread still waiting takes the post as updated, and waits for the new page.
      const waiting = waitingLongShare(shares);
      const waitingDid = waiting && archivedBlueskyDid(ws.siteDir);
      const siteUrl = waitingDid ? await (deps.readSiteUrl || readSiteUrl)(ws.siteDir) : null;
      if (siteUrl) {
        shared = refreshLongShare({ db, share: waiting, doc: saved, pageUrl: publicUrl(siteUrl, saved, collectionsConfig), did: waitingDid });
        armShare = waiting.armed && documentAccess(ws.siteDir, saved.meta) === 'public';
      }
    } else if (kind === 'unpublish' && shares.length) {
      blueskyNotDeleted = (await unpublishStep({ db, shares, deleteBluesky, bsky })).notDeleted;
    }
  } catch (err) {
    revertStatus();
    if (carriesTheme) restoreFile(settingFile, settingBefore);
    throw err;
  }
  if (bsky) {
    // A shared post's article record says what the page says now (Update, or Publish after an Unpublish that kept it).
    const long = publish && documentAccess(ws.siteDir, saved.meta) === 'public' ? activeShare(sharesForDoc(db, docId), ['card', 'thread']) : null;
    if (long && long.docRkey && long.docStatus !== 'none' && long.docStatus !== 'reserved') {
      await refreshArticle({ db, share: long, doc: saved, bsky, deps: { article: await shareArticle(ws.siteDir, saved, collectionsConfig) } });
    }
    // Records of posts that are gone or no longer public (this one, or any other) go before the file is rebuilt.
    await sweepDocuments({ db, ws, bsky });
    recordSyndication(ws, db, collectionsConfig);
  }

  // 3. Commit the backup paths (pending saves included) and this post's pages: its
  // current page, plus any old one (renamed or unpublished) still in HEAD.
  const status = await deps.gitStatus(ws.siteDir);
  let sha = null;
  if (status.isRepo) {
    let pages;
    try {
      pages = await postPages(ws, docId, outputPaths(saved, collectionsConfig).html, {
        git: { changedSinceHead: deps.changedSinceHead, readHead: deps.readHead, hasHead: deps.hasHead }, collectionsConfig,
      });
    } catch (err) {
      // Committing without the page would report success while the old page stays live.
      revertStatus();
      throw new Error(`Nothing was committed: could not list this post's pages (${err.message})`);
    }
    // A hand-written page at the same URL that a take over removed (now or at an earlier save):
    // its deletion goes live with the page (commitPaths skips it when git never had it).
    const twin = publish ? sameUrlPage(saved, collectionsConfig) : null;
    if (twin && !existsSync(join(ws.siteDir, twin))) pages.push(twin);
    const label = { publish: 'Publish', update: 'Update', unpublish: 'Unpublish' }[kind];
    // Publish/Update carry the theme setting and custom themes (R3); Unpublish does not.
    // All three carry the feed snapshots: the build ran, so they are current.
    const themePaths = publish ? [...THEME_PATHS] : [];
    const commit = () => deps.commitPaths(ws.siteDir, [...BACKUP_PATHS, ...themePaths, ...FEED_SNAPSHOT_PATHS, ...SYNDICATION_PATHS, ...pages], `${label}: ${saved.meta.title || saved.meta.slug}`);
    sha = publish ? await commitWithTheme(ws, deps.readHead || gitReadHead, commit) : await commit();
  }

  const siteUrl = publish ? await (deps.readSiteUrl || readSiteUrl)(ws.siteDir) : null;
  const url = publish ? publicUrl(siteUrl, saved, collectionsConfig) : null;
  // A friends or private page is not on the public URL: the live check cannot see it.
  const access = publish ? documentAccess(ws.siteDir, saved.meta) : 'public';
  const restricted = access !== 'public' ? { restricted: true, access } : {};
  // Item cards that will show nothing (item gone, a draft, or above the post's level): the post still goes out.
  const cards = publish ? itemCardWarnings(db, saved, access, ws.siteDir) : [];
  const cardWarnings = cards.length ? { cardWarnings: cards } : {};
  const bluesky = {
    ...(shared ? { share: { id: shared.id, kind: shared.kind, status: shared.status } } : {}),
    ...(blueskyNotEdited ? { blueskyNotEdited: true } : {}),
    ...(blueskyNotDeleted ? { blueskyNotDeleted: true } : {}),
  };
  const done = (pushStatus, rebased = false) => ({ status: pushStatus, url, sha, rebased, kind, expectedText, ...restricted, ...cardWarnings, ...bluesky });
  // The link card or thread waits for the page this build made to be live (a failed
  // push only means it is not live in time: the share is kept and offered).
  if (armShare && bsky.runner && url && expectedText != null) bsky.runner.arm(shared.id, { url, expectedText });

  // 4. Push (pushes every local commit, including earlier unpushed ones).
  if (!status.isRepo || !status.hasRemote || !status.hasUpstream) return done('saved');
  let pushResult;
  try {
    pushResult = await deps.push(ws.siteDir, { yieldUntracked: [...THEME_PATHS], resolveConflicts: themeConflictResolver(ws) });
  } catch (err) {
    if (err instanceof GitNotConnectedError) return done('saved');
    throw err;
  }
  // Another computer changed the theme meanwhile: the post went out, GitHub's theme was kept.
  const themeFromElsewhere = (pushResult?.resolved || []).some((f) => THEME_PATHS.some((p) => f === p || f.startsWith(`${p}/`)));
  return { ...done('pushed', Boolean(pushResult?.rebased)), ...(themeFromElsewhere ? { themeFromElsewhere } : {}) };
}
