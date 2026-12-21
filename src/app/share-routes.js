/**
 * A site's Bluesky shares: what is not sent yet (Send, Drop), a sent post
 * whose article record is missing (Retry), and a preview of what a post would
 * look like on Bluesky.
 *
 * @module app/share-routes
 */

import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { validAccess } from '../schema/content-schema.js';
import { sendJson } from '../server/router.js';
import { getDocument } from '../store/content.js';
import { getCollectionsConfig } from '../sync/site-files.js';
import { documentAccess } from '../sync/section-access.js';
import { postUrlPath, outputPaths } from '../sync/paths.js';
import { syncDocument } from '../sync/to-site.js';
import { mediaAltLookup } from '../media/alt-lookup.js';
import { mediaFileOf } from '../media/usage.js';
import { ACCEPTED } from '../media/types.js';
import { GitNotConnectedError } from '../git/git.js';
import { getShare, pendingShares, sharesForDoc, updateShare } from '../bluesky/shares.js';
import { sendShare, sendInFlight, writeArticle } from '../bluesky/sender.js';
import { shortPostPlan, linkCardPlan, articleThreadPlan } from '../bluesky/compose.js';
import { graphemeCount, findFacets } from '../bluesky/text.js';
import { blueskyMessage } from '../bluesky/account.js';
import { THEME_PATHS, SYNDICATION_PATHS, postPages } from './site-git.js';
import { themeConflictResolver } from './site-theme.js';
import { readSiteUrl, publicUrl, shareArticle } from './publish.js';
import { recordSyndication, sweepDocuments, ONLY_PUBLIC } from './publish-bluesky.js';

// The article for a share's standard.site records lives with Publish, which refreshes it too.
export { shareArticle };

/**
 * Read a library image for Bluesky: `/media/<file>` from the site's media folder.
 * @param {string} mediaDir
 * @returns {(src: string) => Promise<{ bytes: Uint8Array, mimeType: string }>}
 */
export function mediaReader(mediaDir) {
  return async (src) => {
    const file = mediaFileOf(src);
    if (!file) throw new Error(`Only pictures in your media library can go to Bluesky (${src}).`);
    const ext = extname(file).slice(1).toLowerCase();
    const type = ACCEPTED.find((t) => t.kind === 'image' && t.exts.includes(ext));
    if (!type) throw new Error(`${file} is not a picture Bluesky can show.`);
    return { bytes: new Uint8Array(await readFile(join(mediaDir, file))), mimeType: type.mime };
  };
}

export const NO_THUMB_WARNING = "The card's image can't be sent, so the card will go out without one.";
const MENTION_WARNING = (handle) => `@${handle} isn't a Bluesky account, so it will go out as plain text.`;
const NO_OMISSIONS = Object.freeze({ code: 0, table: 0, embed: 0 });

const summary = (s) => ({ id: s.id, docId: s.docId, kind: s.kind, status: s.status, docStatus: s.docStatus, error: s.error });
/** Sent, but its standard.site article record is not on Bluesky (Retry writes it). */
const articleMissing = (s) => s.status === 'sent' && s.docStatus === 'failed';
const titleOf = (doc) => (doc ? doc.meta.title || doc.meta.slug : '');

/**
 * @param {{ add: Function }} router
 * @param {string} prefix - `/api/sites/<id>`
 * @param {{
 *   ws: import('../workspace/workspace.js').Workspace,
 *   db: import('better-sqlite3').Database,
 *   backup: { exclusive: Function }, writes: Function,
 *   git: { commitPaths: Function, push: Function, gitStatus: Function, hasHead: Function, readHead: Function, changedSinceHead: Function },
 *   bluesky: { openClient: Function, resolveHandle: Function, readMedia: Function, runner: ReturnType<typeof import('../bluesky/runner.js').createShareRunner> },
 *   liveTarget: (doc: Object) => Promise<{ url: string, expectedText: string }|null>,
 * }} ctx
 */
export function mountShareRoutes(router, prefix, { ws, db, backup, writes, git, bluesky, liveTarget }) {
  // Not sent yet: reserved or failed, and not waiting for the live page; and sent ones missing their article record.
  // A share whose send is running now is left out (its article record is written with it).
  router.add('GET', `${prefix}/shares/pending`, (req, res) => {
    const shares = pendingShares(db).filter((s) => !s.armed && !sendInFlight(s.id))
      .map((s) => ({ ...summary(s), title: titleOf(getDocument(db, s.docId)) }));
    sendJson(res, 200, { shares });
  });

  // A document's shares (no post text): lets the editor tell whether it was shared or has sent posts.
  router.add('GET', `${prefix}/documents/:id/shares`, (req, res) => {
    if (!getDocument(db, req.params.id)) return sendJson(res, 404, { error: 'Document not found' });
    sendJson(res, 200, { shares: sharesForDoc(db, req.params.id).map(summary) });
  });

  /**
   * Commit `paths` (those that changed; nothing when none did) and push, as
   * Publish does. Takes the backup and write locks. `prepare` runs first, inside
   * them, and may name more paths to commit.
   * @param {{ paths: readonly string[], message: string, prepare: (st: Object) => Promise<string[]|void>|string[]|void }} o
   * @returns {Promise<'saved'|'pushed'>}
   */
  function commitSite({ prepare, paths, message }) {
    return backup.exclusive(() => writes(async () => {
      const st = await git.gitStatus(ws.siteDir);
      const extra = await prepare(st);
      if (!st.isRepo) return 'saved';
      await git.commitPaths(ws.siteDir, [...paths, ...(extra || [])], message);
      if (!st.hasRemote || !st.hasUpstream) return 'saved';
      try {
        await git.push(ws.siteDir, { yieldUntracked: [...THEME_PATHS], resolveConflicts: themeConflictResolver(ws) });
      } catch (err) {
        if (err instanceof GitNotConnectedError) return 'saved';
        throw err;
      }
      return 'pushed';
    }));
  }

  /** The share and its published, public document, or an answer saying why not. */
  function sendable(id) {
    const share = getShare(db, id);
    if (!share) return { status: 404, body: { error: 'There is no such share.' } };
    if (share.status !== 'reserved' && share.status !== 'failed') {
      return { status: 409, body: { error: share.status === 'sent' ? 'This was sent to Bluesky already.' : `This share was ${share.status}, so it is not sent.` } };
    }
    const doc = getDocument(db, share.docId);
    if (!doc || doc.meta.status !== 'published') return { status: 409, body: { error: 'Publish the post first, then send it to Bluesky.' } };
    if (documentAccess(ws.siteDir, doc.meta) !== 'public') return { status: 400, body: { error: ONLY_PUBLIC } };
    return { share, doc };
  }

  // Send: a short post goes now, then data/syndication.json and the post's page are committed and pushed;
  // a link card or thread waits for the live page again.
  router.add('POST', `${prefix}/shares/:id/send`, async (req, res) => {
    const found = sendable(req.params.id);
    if (!found.share) return sendJson(res, found.status, found.body);
    const { doc } = found;
    let { share } = found;
    if (share.kind !== 'short') {
      const target = await liveTarget(doc);
      if (!target) return sendJson(res, 409, { error: "Can't tell when the page is live: add siteUrl to config/data.js." });
      bluesky.runner.arm(share.id, target);
      return sendJson(res, 200, { share: summary(getShare(db, share.id)), waiting: true });
    }
    try {
      const client = await bluesky.openClient();
      share = await sendShare({ db, share, client, readMedia: bluesky.readMedia });
    } catch (err) {
      share = updateShare(db, share.id, { status: 'failed', error: blueskyMessage(err) });
    }
    share = updateShare(db, share.id, { armed: false });
    if (share.status !== 'sent') return sendJson(res, 409, { error: 'bluesky', message: share.error, shareId: share.id });
    try {
      const collectionsConfig = getCollectionsConfig(db);
      const status = await commitSite({ paths: SYNDICATION_PATHS, message: `Record Bluesky post for ${titleOf(doc)}`, prepare: async (st) => {
        // VP quit after the send at Publish, before its commit: the page never went live, so it
        // goes with the record (written as Publish writes it). A page already live is left as it
        // is: an edit saved since waits for Update.
        const current = getDocument(db, doc.id) || doc;
        const html = outputPaths(current, collectionsConfig).html;
        const neverLive = st.isRepo && Boolean(html)
          && (!(await git.hasHead(ws.siteDir)) || (await git.readHead(ws.siteDir, html)) === null);
        if (neverLive) syncDocument(ws, current, { mediaAlt: mediaAltLookup(db), collectionsConfig });
        recordSyndication(ws, db, collectionsConfig);
        return neverLive ? postPages(ws, doc.id, html, { git, collectionsConfig }) : [];
      } });
      sendJson(res, 200, { share: summary(share), status });
    } catch (err) {
      // The post is on Bluesky; only recording it failed. The next commit VP makes records it.
      sendJson(res, 502, { error: err.message, share: summary(share) });
    }
  });

  // Drop: never send it. Its entries (posts and article record) leave data/syndication.json,
  // which is committed and pushed, so no page keeps a tag to a record that won't exist.
  router.add('POST', `${prefix}/shares/:id/drop`, async (req, res) => {
    const share = getShare(db, req.params.id);
    if (!share) return sendJson(res, 404, { error: 'There is no such share.' });
    if (articleMissing(share)) {
      return sendJson(res, 409, { error: 'The post is on Bluesky already; only its article record is missing. Retry it, or unpublish the post to delete it.' });
    }
    if (share.status === 'sent' || share.status === 'deleted') {
      return sendJson(res, 409, { error: 'This was sent to Bluesky already. Unpublish the post to delete it there.' });
    }
    // A thread that failed part-way: what is on Bluesky can only go by an Unpublish.
    const onBluesky = share.posts.findIndex((p) => p.cid);
    if (onBluesky >= 0) {
      return sendJson(res, 409, { error: `Part ${onBluesky + 1} is on Bluesky already. Send the rest, or unpublish the post to delete it.` });
    }
    bluesky.runner.cancel(share.id);
    const dropped = updateShare(db, share.id, { status: 'dropped', armed: false });
    const doc = getDocument(db, share.docId);
    // Its article record may be on Bluesky already (the send failed after writing it): it goes now.
    // A failure only warns (sweepDocuments); the drop stands and the next publish tries again.
    try {
      await sweepDocuments({ db, ws, bsky: bluesky });
    } catch (err) {
      console.warn(`The article record on Bluesky was not deleted: ${blueskyMessage(err)}`);
    }
    try {
      const status = await commitSite({
        paths: SYNDICATION_PATHS,
        message: `Bluesky: drop share for ${titleOf(doc) || share.docId}`,
        prepare: () => { recordSyndication(ws, db, getCollectionsConfig(db)); },
      });
      sendJson(res, 200, { share: summary(dropped), status });
    } catch (err) {
      // The drop stands; only recording it failed. The next commit VP makes records it.
      sendJson(res, 502, { error: err.message, share: summary(dropped) });
    }
  });

  // Retry a sent post's missing article record: writes the record only, never a post.
  router.add('POST', `${prefix}/shares/:id/retry-article`, async (req, res) => {
    let share = getShare(db, req.params.id);
    if (!share) return sendJson(res, 404, { error: 'There is no such share.' });
    if (!articleMissing(share)) return sendJson(res, 409, { error: 'This share has no missing article record.' });
    if (sendInFlight(share.id)) return sendJson(res, 409, { error: 'It is being sent now: its article record is written with it.' });
    const doc = getDocument(db, share.docId);
    if (!doc || doc.meta.status !== 'published') return sendJson(res, 409, { error: 'Publish the post first, then retry its article record.' });
    if (documentAccess(ws.siteDir, doc.meta) !== 'public') return sendJson(res, 400, { error: ONLY_PUBLIC });
    try {
      const article = await shareArticle(ws.siteDir, doc, getCollectionsConfig(db));
      if (!article) throw new Error("VP couldn't read the site's details (siteUrl in config/data.js).");
      const client = await bluesky.openClient();
      share = await writeArticle({ db, share, client, deps: { article, readMedia: bluesky.readMedia } });
    } catch (err) {
      share = updateShare(db, share.id, { error: blueskyMessage(err) });
    }
    if (share.docStatus === 'failed') return sendJson(res, 409, { error: 'bluesky', message: share.error, share: summary(share) });
    sendJson(res, 200, { share: summary(share) });
  });

  // What the post would look like on Bluesky. Writes nothing. `blocks` (optional) are the text on
  // screen in the editor, used in place of the saved ones, so the preview follows what is typed.
  router.add('POST', `${prefix}/documents/:id/shares/preview`, async (req, res) => {
    const doc = getDocument(db, req.params.id);
    if (!doc) return sendJson(res, 404, { error: 'Document not found' });
    const { kind, text = '', blocks, access } = req.body || {};
    if (!['short', 'card', 'thread'].includes(kind) || typeof text !== 'string' || (blocks !== undefined && !Array.isArray(blocks)) || (access !== undefined && !validAccess.includes(access))) {
      return sendJson(res, 400, { error: 'Expected { kind: short, card or thread, text?: string, blocks?: array, access?: public, friends or private }' });
    }
    const collectionsConfig = getCollectionsConfig(db);
    const pageUrl = publicUrl(await readSiteUrl(ws.siteDir), doc, collectionsConfig) || postUrlPath(doc, collectionsConfig);
    let plan;
    try {
      plan = kind === 'short' ? shortPostPlan(blocks ? { ...doc, blocks } : doc)
        : kind === 'card' ? linkCardPlan(doc, { pageUrl, text }) : articleThreadPlan(doc, { pageUrl });
    } catch {
      return sendJson(res, 400, { error: "Those blocks can't be previewed." });
    }
    // Whether Publish may share it: the access on screen (if sent) raised to the section's level
    const shareable = documentAccess(ws.siteDir, { ...doc.meta, ...(access ? { access } : {}) }) === 'public';
    const warnings = [...plan.warnings];
    const thumb = plan.posts.find((p) => p.card && p.card.image);
    if (thumb) {
      try { await bluesky.readMedia(thumb.card.image); } catch { warnings.push(NO_THUMB_WARNING); }
    }
    const handles = [...new Set(plan.posts.flatMap((p) => findFacets(p.text).filter((f) => f.kind === 'mention').map((f) => f.value)))];
    // Looked up signed out: a preview never signs in (Bluesky allows few sign-ins).
    for (const handle of handles) {
      let did = null;
      try { did = await bluesky.resolveHandle(handle); } catch { continue; } // Bluesky isn't ready: no check
      if (!did) warnings.push(MENTION_WARNING(handle));
    }
    sendJson(res, 200, {
      posts: plan.posts.map((p) => ({ text: p.text, count: graphemeCount(p.text), images: p.images, card: p.card })),
      warnings,
      omitted: plan.omitted || { ...NO_OMISSIONS },
      shareable,
    });
  });
}
