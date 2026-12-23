/**
 * The short-post composer: a note (`meta.collection === 'notes'`) has no
 * title, takes only text and images, and shows the Bluesky posts it will
 * become, with each post's count, as you type.
 *
 * No ProseMirror here: the editor passes what it knows in.
 *
 * @module editor/short-post
 */

import { SITE, displayMediaUrl } from './site-context.js';

const LIMIT = 300;
const DEBOUNCE_MS = 300;

/** The insert-menu entries a short post may use (text is typed; images are inserted; characters go in the text). */
const ALLOWED_INSERTS = new Set(['figure', 'emoji', 'symbol']);

/** @param {{ collection?: string }} [meta] */
export const isShortPost = (meta) => meta?.collection === 'notes';

/**
 * Attributes that hide the title line of a short post (null for any other post).
 * @param {{ collection?: string }} meta
 * @returns {Object|null}
 */
export function titleAttrs(meta) {
  return isShortPost(meta) ? { class: 'doc-title-none', hidden: '', 'aria-hidden': 'true' } : null;
}

/**
 * Whether a short post may insert this menu entry; every other post may insert all.
 * @param {{ collection?: string }} meta
 * @param {{ id: string }} entry
 */
export const insertAllowed = (meta, entry) => !isShortPost(meta) || ALLOWED_INSERTS.has(entry.id);

/** Whether the Services answer says Bluesky has a key and is on. */
export function blueskyReady(services) {
  const all = (services?.groups || []).flatMap((g) => g.services || []);
  return all.find((s) => s.id === 'bluesky')?.ready === true;
}

/**
 * The primary button's text for a draft short post: it names Bluesky only
 * when Bluesky is ready and the post is public.
 * @param {{ collection?: string, access?: string }} meta
 * @param {boolean} ready
 * @param {boolean} [shareable] - the server's answer (it counts the section's level); without it, `meta.access` decides
 */
export function publishLabel(meta, ready, shareable) {
  const open = typeof shareable === 'boolean' ? shareable : !meta?.access || meta.access === 'public';
  return isShortPost(meta) && ready && open ? 'Publish and post to Bluesky' : 'Publish';
}

let shareableNow;
/** The server's last answer to "can this post be shared?" (undefined: not known). */
export const setShareable = (v) => { shareableNow = typeof v === 'boolean' ? v : undefined; };
export const getShareable = () => shareableNow;

/** `287 / 300` */
export const countText = (n) => `${n} / ${LIMIT}`;

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {Object} options
 * @param {{ previewShares: (id: string, body: Object) => Promise<{ posts: Object[], warnings?: string[] }> }} options.api
 * @param {() => { id: string, blocks: Object[], access?: string }|null} options.getDoc - the open post, with the blocks on screen
 * @param {(answer: { shareable: boolean|undefined, warnings: string[], posts: Object[] }) => void} [options.onAnswer] - each preview's outcome (posts: each with its `count`)
 * @param {number} [options.delayMs] - quiet time before a preview is asked for
 * @param {string|null} [options.site] - the site being edited (its media are served under `/sites/<id>/media/`)
 * @returns {{ el: HTMLElement, schedule: () => void, refresh: () => Promise<void>, clear: () => void }}
 */
export function createComposer({ api, getDoc, onAnswer, delayMs = DEBOUNCE_MS, site = SITE }) {
  const root = el('section', { class: 'short-composer', 'aria-label': 'Your post on Bluesky' });
  const heading = el('h2', { class: 'short-composer-title' }, 'Your post on Bluesky');
  const list = el('div', { class: 'short-composer-posts' });
  const warnings = el('ul', { class: 'short-composer-warnings', role: 'status' });
  root.append(heading, list, warnings);
  let timer = null;
  let latest = 0;

  function show(posts, notes) {
    list.replaceChildren();
    warnings.replaceChildren();
    const shown = posts.filter((p) => p.text || (p.images || []).length);
    if (!shown.length) list.append(el('p', { class: 'hint' }, 'Your post shows here as you type.'));
    else if (shown.length > 1) list.append(el('p', { class: 'hint' }, `This goes out as ${shown.length} posts.`));
    shown.forEach((post, i) => {
      const card = el('article', { class: 'short-composer-post', 'data-post': String(i + 1) });
      if (post.text) card.append(el('p', { class: 'short-composer-text' }, post.text));
      for (const image of post.images || []) {
        card.append(el('img', { src: displayMediaUrl(image.src, site), alt: image.alt || '', width: '96', height: '96' }));
      }
      card.append(el('p', { class: 'short-composer-count', 'data-count': '' }, countText(post.count)));
      list.append(card);
    });
    for (const note of notes) warnings.append(el('li', { 'data-warning': '' }, note));
  }

  async function refresh() {
    const doc = getDoc();
    if (!doc?.id) return;
    const mine = ++latest;
    let answer;
    try {
      answer = await api.previewShares(doc.id, { kind: 'short', blocks: doc.blocks, ...(doc.access ? { access: doc.access } : {}) });
    } catch {
      if (mine === latest) show([], ["Can't show the preview right now."]);
      return;
    }
    if (mine !== latest) return;
    show(answer.posts || [], answer.warnings || []);
    onAnswer?.({ shareable: answer.shareable, warnings: answer.warnings || [], posts: answer.posts || [] });
  }

  return {
    el: root,
    refresh,
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(refresh, delayMs);
    },
    clear() {
      clearTimeout(timer);
      latest += 1;
      list.replaceChildren();
      warnings.replaceChildren();
    },
  };
}
