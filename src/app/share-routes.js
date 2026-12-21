/**
 * A site's Bluesky shares: what is not sent yet (Send, Drop) and a preview of
 * what a post would look like on Bluesky.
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
import { sendShare } from '../bluesky/sender.js';
import { shortPostPlan, linkCardPlan, articleThreadPlan, articleText } from '../bluesky/compose.js';
import { graphemeCount, findFacets } from '../bluesky/text.js';
import { blueskyMessage } from '../bluesky/account.js';
import { THEME_PATHS, SYNDICATION_PATHS, postPages } from './site-git.js';
import { themeConflictResolver } from './site-theme.js';
import { readSiteUrl, readSiteInfo, publicUrl } from './publish.js';
import { recordSyndication, ONLY_PUBLIC } from './publish-bluesky.js';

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

export const NO_THUMB_WARNING = "The card's image can't be sent, so the card will go out without one.";
const MENTION_WARNING = (handle) => `@${handle} isn't a Bluesky account, so it will go out as plain text.`;
const NO_OMISSIONS = Object.freeze({ code: 0, table: 0, embed: 0 });

const summary = (s) => ({ id: s.id, docId: s.docId, kind: s.kind, status: s.status, error: s.error });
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
  // Not sent yet: reserved or failed, and not waiting for the live page.
  router.add('GET', `${prefix}/shares/pending`, (req, res) => {
    const shares = pendingShares(db).filter((s) => !s.armed)
      .map((s) => ({ ...summary(s), title: titleOf(getDocument(db, s.docId)) }));
    sendJson(res, 200, { shares });
  });

  // A document's shares (no post text): lets the editor tell whether it was shared or has sent posts.
  router.add('GET', `${prefix}/documents/:id/shares`, (req, res) => {
    if (!getDocument(db, req.params.id)) return sendJson(res, 404, { error: 'Document not found' });
    sendJson(res, 200, { shares: sharesForDoc(db, req.params.id).map(summary) });
  });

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
      const status = await backup.exclusive(() => writes(async () => {
        const collectionsConfig = getCollectionsConfig(db);
        const st = await git.gitStatus(ws.siteDir);
        // VP quit after the send at Publish, before its commit: the page never went live, so it
        // goes with the record (written as Publish writes it). A page already live is left as it
        // is: an edit saved since waits for Update.
        const current = getDocument(db, doc.id) || doc;
        const html = outputPaths(current, collectionsConfig).html;
        const neverLive = st.isRepo && Boolean(html)
          && (!(await git.hasHead(ws.siteDir)) || (await git.readHead(ws.siteDir, html)) === null);
        if (neverLive) syncDocument(ws, current, { mediaAlt: mediaAltLookup(db), collectionsConfig });
        recordSyndication(ws, db, collectionsConfig);
        if (!st.isRepo) return 'saved';
        const pages = neverLive ? await postPages(ws, doc.id, html, { git, collectionsConfig }) : [];
        await git.commitPaths(ws.siteDir, [...SYNDICATION_PATHS, ...pages], `Record Bluesky post for ${titleOf(doc)}`);
        if (!st.hasRemote || !st.hasUpstream) return 'saved';
        try {
          await git.push(ws.siteDir, { yieldUntracked: [...THEME_PATHS], resolveConflicts: themeConflictResolver(ws) });
        } catch (err) {
          if (err instanceof GitNotConnectedError) return 'saved';
          throw err;
        }
        return 'pushed';
      }));
      sendJson(res, 200, { share: summary(share), status });
    } catch (err) {
      // The post is on Bluesky; only recording it failed. The next commit VP makes records it.
      sendJson(res, 502, { error: err.message, share: summary(share) });
    }
  });

  // Drop: never send it; its entries leave data/syndication.json on the next commit VP makes.
  router.add('POST', `${prefix}/shares/:id/drop`, (req, res) => {
    const share = getShare(db, req.params.id);
    if (!share) return sendJson(res, 404, { error: 'There is no such share.' });
    if (share.status === 'sent' || share.status === 'deleted') {
      return sendJson(res, 409, { error: 'This was sent to Bluesky already. Unpublish the post to delete it there.' });
    }
    // A thread that failed part-way: what is on Bluesky can only go by an Unpublish.
    const onBluesky = share.posts.findIndex((p) => p.cid);
    if (onBluesky >= 0) {
      return sendJson(res, 409, { error: `Part ${onBluesky + 1} is on Bluesky already. Send the rest, or unpublish the post to delete it.` });
    }
    bluesky.runner.cancel(share.id);
    sendJson(res, 200, { share: summary(updateShare(db, share.id, { status: 'dropped', armed: false })) });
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
