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
import { updateShare, POST_COLLECTION } from './shares.js';

const FEATURE = {
  link: (v) => ({ $type: 'app.bsky.richtext.facet#link', uri: v }),
  mention: (did) => ({ $type: 'app.bsky.richtext.facet#mention', did }),
  tag: (v) => ({ $type: 'app.bsky.richtext.facet#tag', tag: v }),
};

/** Facets for one post's text. Mentions Bluesky can't resolve stay plain text. */
async function facetsFor(text, client) {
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

/** The embed for a post: its images, else its link card, else none. */
async function embedFor(post, deps) {
  if (post.images && post.images.length) {
    const images = [];
    for (const img of post.images) images.push({ alt: img.alt || '', image: await uploadImage(img.src, deps) });
    return { $type: 'app.bsky.embed.images', images };
  }
  if (post.card) {
    const external = { uri: post.card.uri, title: post.card.title || '', description: post.card.description || '' };
    if (post.card.image) external.thumb = await uploadImage(post.card.image, deps);
    return { $type: 'app.bsky.embed.external', external };
  }
  return null;
}

/** Create the record, or read it back if a previous send already made it. */
async function createOrFind(client, rkey, record) {
  try {
    return await client.createRecord({ collection: POST_COLLECTION, rkey, record });
  } catch (e) {
    if (!(e instanceof BlueskyError) || e.code !== 'RecordExists') throw e;
    const found = await client.getRecord({ collection: POST_COLLECTION, rkey });
    if (!found) throw e;
    return { uri: found.uri, cid: found.cid };
  }
}

/**
 * Send the posts of a share that have no cid yet, in order.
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
export async function sendShare({ db, share, client, readMedia, fitImage = fitForBluesky, now = () => new Date() }) {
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
      const made = await createOrFind(client, post.rkey, record);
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
