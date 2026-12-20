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
    if (n.type === 'component') return n.children ? inlineText(n.children) : (typeof n.value === 'string' ? n.value : '');
    return '';
  }).join('');
}

const PROSE = new Set(['paragraph', 'heading', 'list', 'blockquote']);

/** Blocks that hold prose and are read through. */
const WRAPPERS = new Set(['callout', 'collapsible', 'blockquote']);

/**
 * Text of one block, or null when it has none (pictures, rules). Code, tables
 * and everything non-prose become placeholders and are counted in `omitted`.
 */
function blockText(block, omitted) {
  if (!block) return null;
  switch (block.type) {
    case 'paragraph':
    case 'heading': return inlineText(block.children).trim();
    case 'list': return listText(block, omitted);
    case 'code_block': omitted.code++; return PLACEHOLDER.code;
    case 'table': omitted.table++; return PLACEHOLDER.table;
    case 'figure':
    case 'hr': return null;
    case 'definition_list': return definitionText(block, omitted);
    default:
      if (WRAPPERS.has(block.type)) {
        const summary = block.attrs && block.attrs.summary;
        const inner = blocksText(block.children, omitted);
        return [summary, inner].filter(Boolean).join('\n');
      }
      omitted.embed++; return PLACEHOLDER.embed;
  }
}

function blocksText(blocks, omitted, sep = '\n\n') {
  return (blocks || []).map((b) => blockText(b, omitted)).filter((s) => s).join(sep);
}

function listText(block, omitted) {
  const ordered = block.attrs && block.attrs.ordered;
  const lines = [];
  (block.children || []).forEach((item, i) => {
    const inner = blocksText(item.children, omitted, "\n");
    if (!inner) return;
    const indented = inner.split('\n').map((l, n) => (n === 0 ? l : `  ${l}`)).join('\n');
    lines.push(`${ordered ? `${i + 1}. ` : '• '}${indented}`);
  });
  return lines.join('\n');
}

function definitionText(block, omitted) {
  const lines = [];
  let term = '';
  for (const c of block.children || []) {
    if (c.type === 'definition_term') {
      if (term) lines.push(term);
      term = inlineText(c.children).trim();
    } else if (c.type === 'definition_desc') {
      const d = blocksText(c.children, omitted, ' ');
      lines.push(term ? `${term}: ${d}` : d);
      term = '';
    }
  }
  if (term) lines.push(term);
  return lines.join('\n');
}

function imagesOf(blocks) {
  return (blocks || []).filter((b) => b && b.type === 'figure' && b.attrs && b.attrs.src)
    .map((b) => ({ src: b.attrs.src, alt: b.attrs.alt || '' }));
}

/**
 * A document's text blocks as a post, or a numbered thread when they are too long for one
 * (split at paragraph breaks, then sentences, then spaces; a `---` line forces a break).
 * Images go on post 1.
 * @param {{ blocks?: Object[] }} doc
 */
export function shortPostPlan(doc) {
  const blocks = (doc && doc.blocks) || [];
  const warnings = [];
  const text = blocks.filter((b) => PROSE.has(b && b.type)).map((b) => blockText(b, { code: 0, table: 0, embed: 0 })).filter((s) => s).join('\n\n');
  let images = imagesOf(blocks);
  if (images.length > MAX_IMAGES) {
    warnings.push('A post can carry 4 images; the rest are left out.');
    images = images.slice(0, MAX_IMAGES);
  }
  const parts = splitPost(text, { limit: LIMIT });
  if (!parts.length) parts.push('');
  const posts = parts.map((t, i) => ({ text: t, images: i === 0 ? images : [], card: null }));
  if (posts.length > MAX_THREAD) warnings.push(`This thread is ${posts.length} posts long.`);
  return { posts, warnings };
}

/**
 * The article as plain text for a thread. Code, tables and embeds become
 * placeholders; images and rules are left out.
 * @param {Object[]} blocks
 */
export function articleText(blocks) {
  const omitted = { code: 0, table: 0, embed: 0 };
  return { text: blocksText(blocks, omitted), omitted };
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
