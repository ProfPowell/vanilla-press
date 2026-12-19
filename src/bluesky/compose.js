/**
 * Turn a document into planned Bluesky posts: a short post, a link card, or
 * an article as a thread. Nothing here talks to the network.
 *
 * @module bluesky/compose
 */

import { graphemeCount, splitPost } from './text.js';

const LIMIT = 300;
const MAX_IMAGES = 4;
const MAX_THREAD = 10;

const PLACEHOLDER = {
  code: '[code: see the article]',
  table: '[table: see the article]',
  embed: '[embed: see the article]',
};

/** Plain text of inline nodes. A link shows its URL after its text, unless the text is the URL. */
function inlineText(children) {
  return (children || []).map((n) => {
    if (!n) return '';
    if (n.type === 'text') return n.value || '';
    if (n.type === 'link') {
      const text = inlineText(n.children);
      const href = n.attrs && n.attrs.href;
      if (!href || text.trim() === href) return text || href || '';
      return text ? `${text} (${href})` : href;
    }
    return '';
  }).join('');
}

function listText(block) {
  const ordered = block.attrs && block.attrs.ordered;
  return (block.children || []).map((item, i) => {
    const inner = (item.children || [])
      .map((b) => (b.type === 'list' ? listText(b).replace(/^/gm, '  ') : inlineOrBlock(b)))
      .filter(Boolean).join('\n');
    return `${ordered ? `${i + 1}. ` : '• '}${inner}`;
  }).join('\n');
}

function inlineOrBlock(b) {
  if (b.type === 'paragraph' || b.type === 'heading') return inlineText(b.children);
  return '';
}

function quoteText(block) {
  return (block.children || []).map((b) => proseText(b)).filter(Boolean).join('\n\n');
}

/** Text of a prose block, or null when the block is not prose. */
function proseText(block) {
  switch (block && block.type) {
    case 'paragraph':
    case 'heading': return inlineText(block.children).trim();
    case 'list': return listText(block);
    case 'blockquote': return quoteText(block);
    default: return null;
  }
}

function imagesOf(blocks) {
  return (blocks || []).filter((b) => b && b.type === 'figure' && b.attrs && b.attrs.src)
    .map((b) => ({ src: b.attrs.src, alt: b.attrs.alt || '' }));
}

/**
 * One post from a document's text blocks, with its images on post 1.
 * @param {{ blocks?: Object[] }} doc
 */
export function shortPostPlan(doc) {
  const blocks = (doc && doc.blocks) || [];
  const warnings = [];
  const text = blocks.map(proseText).filter((s) => s).join('\n\n');
  let images = imagesOf(blocks);
  if (images.length > MAX_IMAGES) {
    warnings.push('A post can carry 4 images; the rest are left out.');
    images = images.slice(0, MAX_IMAGES);
  }
  return { posts: [{ text, images, card: null }], warnings };
}

/**
 * The article as plain text for a thread. Code, tables and embeds become
 * placeholders; images and rules are left out.
 * @param {Object[]} blocks
 */
export function articleText(blocks) {
  const omitted = { code: 0, table: 0, embed: 0 };
  const parts = [];
  for (const block of blocks || []) {
    if (!block) continue;
    const prose = proseText(block);
    if (prose !== null) {
      if (prose) parts.push(prose);
    } else if (block.type === 'code_block') {
      omitted.code++; parts.push(PLACEHOLDER.code);
    } else if (block.type === 'table') {
      omitted.table++; parts.push(PLACEHOLDER.table);
    } else if (block.type === 'figure' || block.type === 'hr') {
      // pictures and rules have no text form
    } else {
      omitted.embed++; parts.push(PLACEHOLDER.embed);
    }
  }
  return { text: parts.join('\n\n'), omitted };
}

function cardOf(doc, pageUrl) {
  const meta = (doc && doc.meta) || {};
  return { uri: pageUrl, title: meta.title || '', description: meta.description || '', image: meta.image || null };
}

/**
 * One post carrying a link card for the page.
 * @param {Object} doc
 * @param {{ pageUrl: string, text?: string }} opts
 */
export function linkCardPlan(doc, { pageUrl, text = '' }) {
  const warnings = [];
  if (graphemeCount(text) > LIMIT) warnings.push('Your text is over 300 characters.');
  return { posts: [{ text, images: [], card: cardOf(doc, pageUrl) }], warnings };
}

/**
 * The article as a numbered thread; post 1 carries the link card.
 * @param {Object} doc
 * @param {{ pageUrl: string }} opts
 */
export function articleThreadPlan(doc, { pageUrl }) {
  const { text, omitted } = articleText((doc && doc.blocks) || []);
  const posts = splitPost(text, { limit: LIMIT }).map((t, i) => ({
    text: t, images: [], card: i === 0 ? cardOf(doc, pageUrl) : null,
  }));
  const warnings = [];
  if (posts.length > MAX_THREAD) warnings.push(`This thread is ${posts.length} posts long.`);
  return { posts, omitted, warnings };
}
