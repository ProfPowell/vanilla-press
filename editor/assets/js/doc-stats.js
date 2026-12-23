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

/** Whether the Bluesky short-post preview runs for this document: only notes. */
export { isShortPost as shouldPreviewShort } from './short-post.js';
