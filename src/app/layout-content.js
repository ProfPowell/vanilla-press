/**
 * Whether a layout shows the page's text. Pure (no Node APIs): the server's
 * layouts listing (site-layouts.js) and the editor (settings-view.js) both use it.
 *
 * @module app/layout-content
 */

/**
 * Whether a layout's HTML places the page's text (`${content}`, outside comments).
 * @param {string} layoutHtml
 * @returns {boolean}
 */
export function layoutShowsContent(layoutHtml) {
  if (typeof layoutHtml !== 'string') return false;
  return /\$\{\s*content\s*\}/.test(layoutHtml.replace(/<!--[\s\S]*?-->/g, ''));
}
