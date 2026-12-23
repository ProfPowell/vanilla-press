/**
 * Document statistics for the status bar: words, characters, reading time.
 * Pure functions over the block AST (`toBlockAst`); no DOM, no ProseMirror.
 *
 * @module editor/doc-stats
 */

const WORDS_PER_MINUTE = 230;
const WORD = /[\p{L}\p{N}]/u;
const INLINE = new Set(['text', 'link', 'footnote_ref', 'hard_break']);

/**
 * Words and characters in a piece of text (a selection, a title).
 * A word is a whitespace-separated run holding a letter or digit;
 * characters are the length without newlines.
 * @param {string} text
 * @returns {{ words: number, characters: number }}
 */
export function textStats(text) {
  const s = String(text || '');
  let words = 0;
  for (const run of s.split(/\s+/)) if (run && WORD.test(run)) words += 1;
  return { words, characters: s.replace(/[\r\n]/g, '').length };
}

/** Reading time in whole minutes: 0 with no words. */
export const readingMinutes = (words) => (words > 0 ? Math.ceil(words / WORDS_PER_MINUTE) : 0);

/** The text of an inline node, joined without gaps (so `a<b>b</b>` stays one word). */
function inlineText(node) {
  if (node.type === 'text') return node.value || '';
  if (node.type === 'hard_break') return '\n';
  return (node.children || []).map(inlineText).join('');
}

/** Collect prose text runs (one per block of text) and code text. */
function walk(nodes, prose, code) {
  let run = '';
  const flush = () => { if (run) { prose.push(run); run = ''; } };
  for (const node of nodes || []) {
    if (!node) continue;
    if (INLINE.has(node.type)) { run += inlineText(node); continue; }
    flush();
    if (node.type === 'code_block') { code.push(node.value || ''); continue; }
    if (node.children) walk(node.children, prose, code);
  }
  flush();
}

/**
 * @param {{ title?: string, blocks: Object[] }} doc
 * @returns {{ words: number, characters: number, minutes: number }}
 */
export function docStats({ title = '', blocks = [] } = {}) {
  const prose = [];
  const code = [];
  if (title) prose.push(title);
  walk(blocks, prose, code);
  const text = textStats(prose.join('\n'));
  const codeChars = textStats(code.join('\n')).characters;
  return { words: text.words, characters: text.characters + codeChars, minutes: readingMinutes(text.words) };
}

/**
 * Words and characters in the range `from`..`to` of a ProseMirror document,
 * counted like `docStats`: code blocks add characters, never words (so a
 * selection never has more words than the document).
 * @param {import('prosemirror-model').Node} doc
 * @param {number} from
 * @param {number} to
 * @returns {{ words: number, characters: number }}
 */
export function rangeStats(doc, from, to) {
  const prose = [];
  const code = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const start = Math.max(from, pos + 1);
    const end = Math.min(to, pos + 1 + node.content.size);
    if (end > start) (node.type.name === 'code_block' ? code : prose).push(doc.textBetween(start, end, '\n', ''));
    return false;
  });
  const text = textStats(prose.join('\n'));
  return { words: text.words, characters: text.characters + textStats(code.join('\n')).characters };
}

/** Whether the Bluesky short-post preview runs for this document: only notes. */
export { isShortPost as shouldPreviewShort } from './short-post.js';
