/**
 * Send a share's posts to Bluesky. Each post goes out with the record key
 * reserved for it, so sending again (after a failure, a crash or a second
 * click) never makes a second copy: a post that already exists is read back.
 * A link card or thread also writes its standard.site records: the site's
 * publication (once), the article's document before the posts, and the
 * document's link to the card or first post after them.
 *
 * @module bluesky/sender
 */

import { findFacets } from './text.js';
import { BlueskyError } from './client.js';
import { fitForBluesky } from './images.js';
import { getShare, updateShare, POST_COLLECTION } from './shares.js';
import { PUBLICATION_COLLECTION, DOCUMENT_COLLECTION, publicationRecord, documentRecord } from './standard.js';
import { readStandard, SYNDICATION_PATH } from './syndication.js';

const FEATURE = {
  link: (v) => ({ $type: 'app.bsky.richtext.facet#link', uri: v }),
  mention: (did) => ({ $type: 'app.bsky.richtext.facet#mention', did }),
  tag: (v) => ({ $type: 'app.bsky.richtext.facet#tag', tag: v }),
};

/** Facets for one post's text. Mentions Bluesky can't resolve stay plain text. */
export async function facetsFor(text, client) {
  const out = [];
  for (const f of findFacets(text)) {
    let feature;
    if (f.kind === 'mention') {
      const did = await client.resolveHandle(f.value);
      if (!did) continue;
      feature = FEATURE.mention(did);
    } else feature = FEATURE[f.kind](f.value);
    out.push({ index: f.index, features: [feature] });
  }
  return out;
}

async function uploadImage(src, { client, readMedia, fitImage }) {
  const media = await readMedia(src);
  const fitted = await fitImage(media.bytes, media.mimeType);
  return client.uploadBlob(fitted.bytes, fitted.mimeType);
}

/**
 * The embed for a post: its images, else its link card, else none.
 * @param {Object} post
 * @param {{ client: Object, readMedia: Function, fitImage: Function }} deps
 */
export async function embedFor(post, deps) {
  if (post.images && post.images.length) {
    const images = [];
    for (const img of post.images) images.push({ alt: img.alt || '', image: await uploadImage(img.src, deps) });
    return { $type: 'app.bsky.embed.images', images };
  }
  if (post.card) {
    const external = { uri: post.card.uri, title: post.card.title || '', description: post.card.description || '' };
    // A thumb that can't be read or sent is left off: the card still goes out.
    if (post.card.image) {
      try { external.thumb = await uploadImage(post.card.image, deps); } catch { /* no thumb */ }
    }
    return { $type: 'app.bsky.embed.external', external };
  }
  return null;
}

/** Errors that say nothing about whether the record exists: never read back on these. */
const NO_READ_BACK = new Set(['AuthFailed', 'RateLimited', 'Network']);

/**
 * Create the record, or read it back if a previous send already made it. A PDS
 * may answer a duplicate key with a plain error, so any refusal other than
 * sign-in, rate limit or network is checked against what the repo holds.
 */
async function createOrFind(client, collection, rkey, record) {
  try {
    return await client.createRecord({ collection, rkey, record });
  } catch (e) {
    if (!(e instanceof BlueskyError) || NO_READ_BACK.has(e.code)) throw e;
    const found = await client.getRecord({ collection, rkey });
    if (!found) throw e;
    return { uri: found.uri, cid: found.cid };
  }
}

/** The error a sent share carries until its document is linked to its post. */
export const NOT_LINKED = 'Article record not linked yet';

/** Shares that get a standard.site document. */
const ARTICLE_KINDS = new Set(['card', 'thread']);

/**
 * @typedef {{
 *   siteDir: string,
 *   site: { url: string, name?: string, description?: string },
 *   doc: { meta: Object, blocks?: Object[] },
 *   pagePath: string,
 *   text: string,
 * }} Article - what the standard.site records say about the site and the post
 */

function checkArticle(article) {
  if (!article || !article.siteDir || !article.doc || !article.pagePath || !article.site || !article.site.url) {
    throw new Error("VP couldn't read this post's details for its article record.");
  }
}

/**
 * The site's publication, from data/syndication.json (never a new one): its uri
 * and record key. It must be in the signed-in account.
 */
function publicationOf(siteDir, did) {
  const uri = readStandard(siteDir).publication;
  if (!uri) throw new Error(`${SYNDICATION_PATH} has no standard.site publication for the article record.`);
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
  if (!m || m[2] !== PUBLICATION_COLLECTION) throw new Error(`The standard.site publication in ${SYNDICATION_PATH} is not a publication address: ${uri}`);
  if (m[1] !== did) throw new Error(`The standard.site publication in ${SYNDICATION_PATH} belongs to a different Bluesky account than the one signed in.`);
  return { uri, rkey: m[3] };
}

/** The post's featured image as a blob, or undefined when it can't be read or fitted under 1 MB. */
async function coverImageFor(doc, deps) {
  const src = doc && doc.meta && doc.meta.image;
  if (!src) return undefined;
  try { return await uploadImage(src, deps); } catch { return undefined; }
}

async function buildDocument({ client, article, readMedia, fitImage, now, publicationUri, postRef, updated }) {
  const coverImage = await coverImageFor(article.doc, { client, readMedia, fitImage });
  return documentRecord({
    publicationUri, doc: article.doc, path: article.pagePath, text: article.text || '',
    coverImage, postRef, now: now().toISOString(), updated,
  });
}

/** The site's publication record, written if it isn't there yet. @returns its uri */
async function ensurePublication(client, article) {
  checkArticle(article);
  const publication = publicationOf(article.siteDir, client.did);
  if (!(await client.getRecord({ collection: PUBLICATION_COLLECTION, rkey: publication.rkey }))) {
    const { site } = article;
    const name = site.name || new URL(site.url).host;
    await createOrFind(client, PUBLICATION_COLLECTION, publication.rkey, publicationRecord({ url: site.url, name, description: site.description }));
  }
  return publication;
}

/** Before the posts: the publication, if it isn't there yet, then the document without its post ref. */
async function writeUnlinked(share, client, ctx) {
  const publication = await ensurePublication(client, ctx.article);
  if (!(await client.getRecord({ collection: DOCUMENT_COLLECTION, rkey: share.docRkey }))) {
    const record = await buildDocument({ ...ctx, client, publicationUri: publication.uri });
    await createOrFind(client, DOCUMENT_COLLECTION, share.docRkey, record);
  }
}

/** Bluesky refused a putRecord because the record changed since it was read. */
const isSwapMismatch = (e) => e instanceof BlueskyError && /^InvalidSwap\b/.test(e.message);

/**
 * After the posts: the document as written, now with the ref to the card or
 * first post. The put is swapped against the version just read, so a change
 * made elsewhere meanwhile is read again (once) and kept, not overwritten.
 */
async function linkDocument(share, client, ctx, postRef) {
  for (let attempt = 0; ; attempt += 1) {
    const found = await client.getRecord({ collection: DOCUMENT_COLLECTION, rkey: share.docRkey });
    let record;
    if (found) {
      const ref = found.value.bskyPostRef;
      if (ref && ref.uri === postRef.uri && ref.cid === postRef.cid) return;
      record = { ...found.value, bskyPostRef: postRef };
    } else {
      // Gone since it was written: write it again whole.
      checkArticle(ctx.article);
      const publication = publicationOf(ctx.article.siteDir, client.did);
      record = await buildDocument({ ...ctx, client, publicationUri: publication.uri, postRef });
    }
    try {
      await client.putRecord({ collection: DOCUMENT_COLLECTION, rkey: share.docRkey, record, ...(found ? { swapRecord: found.cid } : {}) });
      return;
    } catch (e) {
      if (attempt > 0 || !isSwapMismatch(e)) throw e;
    }
  }
}

/**
 * Write a shared post's document record (and the site's publication, should
 * it be missing) and no post: Retry of a missing article record, and Update.
 * The document is written whole from the article as it is now; once the card
 * or first post is on Bluesky it carries the ref to it
 * (status `linked`), before that it goes without (status `written`). A failure
 * sets the document status `failed` with the error; the share's own status is
 * left as it is.
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   share: import('./shares.js').Share,
 *   client: import('./client.js').BlueskyClient,
 *   deps: {
 *     article: Article,
 *     readMedia: (src: string) => Promise<{ bytes: Uint8Array, mimeType: string }>,
 *     fitImage?: (bytes: Uint8Array, mimeType: string) => Promise<{ bytes: Uint8Array, mimeType: string }>,
 *     now?: () => Date,
 *     updated?: boolean,
 *   }
 * }} opts - updated: set the document's updatedAt (Update)
 * @returns {Promise<import('./shares.js').Share>}
 */
export async function writeArticle({ db, share: given, client, deps }) {
  const { article, readMedia, fitImage = fitForBluesky, now = () => new Date(), updated = false } = deps;
  const share = getShare(db, given.id);
  if (!share) throw new Error('There is no such share.');
  // A sent share's record deleted while its post was not public is written again.
  const deleted = share.docStatus === 'deleted' && share.status !== 'sent';
  if (!ARTICLE_KINDS.has(share.kind) || !share.docRkey || share.docStatus === 'none' || deleted) {
    throw new Error('This share has no article record.');
  }
  const first = share.posts[0];
  const postRef = first && first.uri && first.cid ? { uri: first.uri, cid: first.cid } : null;
  try {
    if (share.posts.some((p) => p.uri && !p.uri.startsWith(`at://${client.did}/`))) {
      throw new Error('This share was made for a different Bluesky account than the one signed in.');
    }
    const publication = await ensurePublication(client, article);
    const record = await buildDocument({ client, article, readMedia, fitImage, now, publicationUri: publication.uri, postRef, updated });
    await client.putRecord({ collection: DOCUMENT_COLLECTION, rkey: share.docRkey, record });
  } catch (e) {
    return updateShare(db, share.id, { docStatus: 'failed', error: (e && e.message) || String(e), updated: now().toISOString() });
  }
  return updateShare(db, share.id, { docStatus: postRef ? 'linked' : 'written', error: null, updated: now().toISOString() });
}

/** Sends running now, by share id: a second send of the same share joins the first. */
const inFlight = new Map();

/**
 * The send of a share that is running now, or null.
 * @param {string} id
 * @returns {Promise<import('./shares.js').Share>|null}
 */
export function sendInFlight(id) {
  return inFlight.get(id) || null;
}

/**
 * Send the posts of a share that have no cid yet, in order. Works from the
 * saved share (the one passed in may be stale); a send of a share that is
 * already being sent returns that send's result.
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   share: import('./shares.js').Share,
 *   client: import('./client.js').BlueskyClient,
 *   readMedia: (src: string) => Promise<{ bytes: Uint8Array, mimeType: string }>,
 *   fitImage?: (bytes: Uint8Array, mimeType: string) => Promise<{ bytes: Uint8Array, mimeType: string }>,
 *   now?: () => Date,
 *   article?: Article,
 * }} opts - article: needed for a link card or thread (its standard.site records); a card
 *   or thread sent without it fails before anything is written
 * @returns {Promise<import('./shares.js').Share>}
 */
export function sendShare(opts) {
  const id = opts.share.id;
  const running = inFlight.get(id);
  if (running) return running;
  const p = send(opts).finally(() => inFlight.delete(id));
  inFlight.set(id, p);
  return p;
}

async function send({ db, share: given, client, readMedia, fitImage = fitForBluesky, now = () => new Date(), article }) {
  const share = getShare(db, given.id);
  if (!share) throw new Error('There is no such share.');
  if (share.status === 'dropped' || share.status === 'deleted') throw new Error(`This share was ${share.status}, so it is not sent.`);
  const posts = share.posts.map((p) => ({ ...p }));
  const deps = { client, readMedia, fitImage };
  const ownPrefix = `at://${client.did}/`;
  const ctx = { article, readMedia, fitImage, now };
  const hasArticle = ARTICLE_KINDS.has(share.kind) && Boolean(share.docRkey) && share.docStatus !== 'none' && share.docStatus !== 'deleted';
  let docStatus = share.docStatus;
  try {
    if (posts.some((p) => p.uri && !p.uri.startsWith(ownPrefix))) {
      throw new Error('This share was made for a different Bluesky account than the one signed in.');
    }
    // The article's records go first, so they exist before Bluesky first sees the card.
    if (hasArticle && (docStatus === 'reserved' || docStatus === 'failed')) {
      await writeUnlinked(share, client, ctx);
      docStatus = 'written';
      updateShare(db, share.id, { docStatus, updated: now().toISOString() });
    }
    for (let i = 0; i < posts.length; i += 1) {
      const post = posts[i];
      if (post.cid) continue;
      // Already there (an earlier send got through, but its answer was lost)? Keep it; upload nothing.
      let made = await client.getRecord({ collection: POST_COLLECTION, rkey: post.rkey });
      if (!made) {
        const record = { $type: 'app.bsky.feed.post', text: post.text, createdAt: now().toISOString(), langs: ['en'] };
        const facets = await facetsFor(post.text, client);
        if (facets.length) record.facets = facets;
        if (i > 0) {
          const root = posts[0];
          const parent = posts[i - 1];
          record.reply = { root: { uri: root.uri, cid: root.cid }, parent: { uri: parent.uri, cid: parent.cid } };
        }
        const embed = await embedFor(post, deps);
        if (embed) record.embed = embed;
        made = await createOrFind(client, POST_COLLECTION, post.rkey, record);
      }
      posts[i] = { ...post, uri: made.uri, cid: made.cid };
      // Save after every post, so a crash part-way keeps what was sent.
      updateShare(db, share.id, { posts, updated: now().toISOString() });
    }
  } catch (e) {
    return updateShare(db, share.id, { posts, status: 'failed', error: (e && e.message) || String(e), updated: now().toISOString() });
  }
  const at = now().toISOString();
  const linking = hasArticle && docStatus !== 'linked';
  // Saved as missing until the link is made, so a crash from here on still lists it for Retry.
  const sent = updateShare(db, share.id, {
    posts, status: 'sent', error: linking ? NOT_LINKED : null, sentAt: share.sentAt || at, updated: at,
    ...(linking ? { docStatus: 'failed' } : {}),
  });
  if (!linking) return sent;
  // The posts are out: a failure from here on is the article record's alone.
  try {
    await linkDocument(share, client, ctx, { uri: posts[0].uri, cid: posts[0].cid });
  } catch (e) {
    return updateShare(db, share.id, { docStatus: 'failed', error: (e && e.message) || String(e), updated: now().toISOString() });
  }
  return updateShare(db, share.id, { docStatus: 'linked', error: null, updated: now().toISOString() });
}
