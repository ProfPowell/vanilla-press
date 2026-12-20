/**
 * Send a share's posts to Bluesky. Each post goes out with the record key
 * reserved for it, so sending again (after a failure, a crash or a second
 * click) never makes a second copy: a post that already exists is read back.
 *
 * @module bluesky/sender
 */

import { findFacets } from './text.js';
import { BlueskyError } from './client.js';
import { fitForBluesky } from './images.js';
import { getShare, updateShare, POST_COLLECTION } from './shares.js';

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
async function createOrFind(client, rkey, record) {
  try {
    return await client.createRecord({ collection: POST_COLLECTION, rkey, record });
  } catch (e) {
    if (!(e instanceof BlueskyError) || NO_READ_BACK.has(e.code)) throw e;
    const found = await client.getRecord({ collection: POST_COLLECTION, rkey });
    if (!found) throw e;
    return { uri: found.uri, cid: found.cid };
  }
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
 *   now?: () => Date
 * }} opts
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

async function send({ db, share: given, client, readMedia, fitImage = fitForBluesky, now = () => new Date() }) {
  const share = getShare(db, given.id);
  if (!share) throw new Error('There is no such share.');
  if (share.status === 'dropped' || share.status === 'deleted') throw new Error(`This share was ${share.status}, so it is not sent.`);
  const posts = share.posts.map((p) => ({ ...p }));
  const deps = { client, readMedia, fitImage };
  const ownPrefix = `at://${client.did}/`;
  try {
    if (posts.some((p) => p.uri && !p.uri.startsWith(ownPrefix))) {
      throw new Error('This share was made for a different Bluesky account than the one signed in.');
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
        made = await createOrFind(client, post.rkey, record);
      }
      posts[i] = { ...post, uri: made.uri, cid: made.cid };
      // Save after every post, so a crash part-way keeps what was sent.
      updateShare(db, share.id, { posts, updated: now().toISOString() });
    }
  } catch (e) {
    return updateShare(db, share.id, { posts, status: 'failed', error: (e && e.message) || String(e), updated: now().toISOString() });
  }
  const at = now().toISOString();
  return updateShare(db, share.id, { posts, status: 'sent', error: null, sentAt: share.sentAt || at, updated: at });
}
