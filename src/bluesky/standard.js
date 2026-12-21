// standard.site records (site.standard.publication / site.standard.document)
// for posts shared to Bluesky. Pure builders; sending lives elsewhere.

export const PUBLICATION_COLLECTION = 'site.standard.publication';
export const DOCUMENT_COLLECTION = 'site.standard.document';

const segmenter = new Intl.Segmenter();
const encoder = new TextEncoder();

// Cut to `max` graphemes (and `maxBytes` UTF-8 bytes when given) without splitting a grapheme.
function clamp(text, max, maxBytes = Infinity) {
  let out = '';
  let count = 0;
  let bytes = 0;
  for (const { segment } of segmenter.segment(String(text || ''))) {
    const b = encoder.encode(segment).length;
    if (count + 1 > max || bytes + b > maxBytes) break;
    out += segment;
    count += 1;
    bytes += b;
  }
  return out;
}

function isoOf(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function cleanTags(tags) {
  return (tags || []).map(t => clamp(String(t).trim().replace(/^#+/, '').trim(), 128)).filter(Boolean);
}

/**
 * The publication record for the site.
 * @param {{ url: string, name: string, description?: string, icon?: Object }} site icon is an uploaded blob (PNG/JPEG under 1 MB)
 */
export function publicationRecord({ url, name, description, icon }) {
  const record = { $type: PUBLICATION_COLLECTION, url: String(url).replace(/\/+$/, ''), name: clamp(name, 500, 5000) };
  if (description) record.description = clamp(description, 3000, 30000);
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
 * @param {string} o.text plain text of the article (cut to 100,000 UTF-8 bytes)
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
    title: clamp(meta.title, 500, 5000),
    path,
  };
  if (meta.description) record.description = clamp(meta.description, 3000, 30000);
  record.publishedAt = isoOf(meta.published || meta.date || meta.created || now) || isoOf(now);
  if (updated) record.updatedAt = (meta.updated && isoOf(meta.updated)) || isoOf(now);
  const tags = cleanTags(meta.tags);
  if (tags.length) record.tags = tags;
  record.textContent = text == null ? text : clamp(text, Infinity, 100000);
  if (coverImage) record.coverImage = coverImage;
  if (postRef) record.bskyPostRef = postRef;
  return record;
}
