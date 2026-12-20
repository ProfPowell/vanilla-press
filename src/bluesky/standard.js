// standard.site records (site.standard.publication / site.standard.document)
// for posts shared to Bluesky. Pure builders; sending lives elsewhere.

export const PUBLICATION_COLLECTION = 'site.standard.publication';
export const DOCUMENT_COLLECTION = 'site.standard.document';

/**
 * The publication record for the site.
 * @param {{ url: string, name: string, description?: string, icon?: Object }} site icon is an uploaded blob (PNG/JPEG under 1 MB)
 */
export function publicationRecord({ url, name, description, icon }) {
  const record = { $type: PUBLICATION_COLLECTION, url, name };
  if (description) record.description = description;
  if (icon) record.icon = icon;
  record.preferences = { showInDiscover: true };
  return record;
}

/**
 * The document record for a shared post.
 * @param {Object} o
 * @param {string} o.publicationUri at:// URI of the publication
 * @param {Object} o.doc the page's document ({ meta })
 * @param {string} o.path page path, e.g. /posts/<slug>/
 * @param {string} o.text plain text of the article
 * @param {Object} [o.coverImage] uploaded blob
 * @param {{ uri: string, cid: string }} [o.postRef] the card / first thread post
 * @param {string} o.now ISO time, used when the post has no date
 * @param {boolean} [o.updated] set updatedAt to `now`
 */
export function documentRecord({ publicationUri, doc, path, text, coverImage, postRef, now, updated }) {
  const meta = (doc && doc.meta) || {};
  const record = {
    $type: DOCUMENT_COLLECTION,
    site: publicationUri,
    title: meta.title || '',
    path,
  };
  const description = meta.summary || meta.description;
  if (description) record.description = description;
  record.publishedAt = meta.date || meta.created || now;
  if (updated) record.updatedAt = now;
  if (meta.tags && meta.tags.length) record.tags = meta.tags;
  record.textContent = text;
  if (coverImage) record.coverImage = coverImage;
  if (postRef) record.bskyPostRef = postRef;
  return record;
}
