/**
 * The Publish panel's Bluesky choices and prompts: Share to Bluesky (Nothing /
 * Link card / Thread) for a long post, the "Publish anyway?" question when
 * Bluesky did not take a short post, the Unpublish "Also delete it from
 * Bluesky" box (asked on Update too, of a shared post no longer public), and
 * what Publish and Update send.
 *
 * @module editor/bluesky-share
 */

import { isShortPost } from './short-post.js';

const LIMIT = 300;
const DEBOUNCE_MS = 300;
let counter = 0;

export const NOT_EDITED_LINE = 'Updated. The Bluesky post stays as first sent.';
export const NOT_DELETED_LINE = "Unpublished. Some Bluesky posts couldn't be deleted.";
export const NOT_DELETED_UPDATE_LINE = "Updated. Some Bluesky posts couldn't be deleted.";
export const SENT_ONCE_LIVE = 'Sent once the page is live.';

/** Shares that still count: not dropped, not deleted. */
const active = (shares) => (shares || []).filter((s) => s.status !== 'dropped' && s.status !== 'deleted');

/** Whether any of the post's shares reached Bluesky. */
export const hasSent = (shares) => (shares || []).some((s) => s.status === 'sent');

/**
 * Whether the Publish panel offers the Bluesky choice: a long post, Bluesky
 * ready, no share yet, and the server says it may be shared (public).
 * @param {{ api: Object, docId: string, meta: Object, ready: boolean, access?: string }} o
 * @returns {Promise<boolean>}
 */
export async function offerShare({ api, docId, meta, ready, access }) {
  if (!ready || isShortPost(meta)) return false;
  try {
    const { shares } = await api.getDocumentShares(docId);
    if (active(shares).length) return false;
    const answer = await api.previewShares(docId, { kind: 'card', text: '', ...(access ? { access } : {}) });
    return answer?.shareable === true;
  } catch {
    return false;
  }
}

/**
 * What Publish sends for a short post: share it when the button says so.
 * @param {{ short: boolean, label: string }} o
 * @returns {{ kind: 'short' }|null}
 */
export function publishShare({ short, label }) {
  return short && label === 'Publish and post to Bluesky' ? { kind: 'short' } : null;
}

/**
 * What Update sends: a short post that was sent goes again as `short`, which is the 5-minute edit.
 * @returns {{ kind: 'short' }|null}
 */
export function updateShare({ meta, shares }) {
  return isShortPost(meta) && (shares || []).some((s) => s.kind === 'short' && s.status === 'sent') ? { kind: 'short' } : null;
}

/** The question when Bluesky did not take a short post. */
export function failureAsk(message) {
  return {
    heading: 'Bluesky did not take this post',
    body: `Bluesky didn't take this post: ${message}. Publish it on your site anyway? You can send it to Bluesky later.`,
    confirm: 'Publish anyway',
    cancel: 'Stop',
    tone: 'primary',
  };
}

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** `1 code block`, `2 tables`. */
function omittedLines(omitted) {
  const names = { code: ['code block', 'code blocks'], table: ['table', 'tables'], embed: ['embed', 'embeds'] };
  return Object.entries(names)
    .filter(([key]) => omitted?.[key] > 0)
    .map(([key, [one, many]]) => `Left out: ${omitted[key]} ${omitted[key] === 1 ? one : many}`);
}

/**
 * The "Also delete it from Bluesky" box for Unpublish, ticked.
 * @returns {{ el: HTMLElement, checked: () => boolean }}
 */
export function deleteChoice() {
  const box = el('input', { type: 'checkbox' });
  box.checked = true;
  const label = el('label', { class: 'bsky-delete' });
  label.append(box, ' Also delete it from Bluesky');
  return { el: label, checked: () => box.checked };
}

/**
 * Whether Update asks about the post's link card or thread on Bluesky: a long
 * post with one sent that is no longer public. `shareable` is the server's
 * answer (it counts the section's level); without it, `meta.access` decides.
 * A share whose article record was deleted already (the post stopped being
 * public before, and its posts were kept) is not asked about again.
 * @param {{ meta: Object, shares: Array<{ kind: string, status: string, docStatus?: string }>, shareable?: boolean }} o
 * @returns {boolean}
 */
export function asksDeleteOnUpdate({ meta, shares, shareable }) {
  const open = typeof shareable === 'boolean' ? shareable : !meta?.access || meta.access === 'public';
  if (open || isShortPost(meta)) return false;
  return (shares || []).some((s) => (s.kind === 'card' || s.kind === 'thread') && s.status === 'sent' && s.docStatus !== 'deleted');
}

/**
 * The Update question for such a post: the Unpublish box (ticked), so the
 * same answer goes as `deleteBluesky`.
 * @param {string} title
 * @returns {{ ask: Object, box: { el: HTMLElement, checked: () => boolean } }}
 */
export function updateDeleteAsk(title) {
  const box = deleteChoice();
  return {
    box,
    ask: {
      heading: `Update "${title}"?`,
      body: 'This post is no longer public, so its article record comes off Bluesky. Its post on Bluesky can go too.',
      confirm: 'Update',
      tone: 'primary',
      extra: box.el,
    },
  };
}

/**
 * The Share to Bluesky choice. `state()` is what to send as `share`.
 * @param {{ api: { previewShares: Function }, docId: string, access?: string, delayMs?: number }} o
 * @returns {{ el: HTMLElement, state: () => { kind: 'none'|'card'|'thread', text?: string } }}
 */
export function createShareChoice({ api, docId, access, delayMs = DEBOUNCE_MS }) {
  const n = ++counter;
  const root = el('fieldset', { class: 'bsky-share' });
  root.append(el('legend', {}, 'Share to Bluesky'));
  const radios = {};
  for (const [kind, label] of [['none', 'Nothing'], ['card', 'Link card'], ['thread', 'Thread']]) {
    const input = el('input', { type: 'radio', name: `bsky-share-${n}`, value: kind });
    radios[kind] = input;
    const wrap = el('label');
    wrap.append(input, ` ${label}`);
    root.append(wrap);
  }
  radios.none.checked = true;
  const textWrap = el('div', { class: 'bsky-share-text', hidden: '' });
  const box = el('textarea', { rows: '3', 'aria-label': 'Text above the link card (optional)', placeholder: 'Say something about it (optional)' });
  const count = el('p', { class: 'bsky-share-count' }, `0 / ${LIMIT}`);
  textWrap.append(box, count);
  const preview = el('div', { class: 'bsky-share-preview', role: 'status' });
  root.append(textWrap, preview, el('p', { class: 'hint' }, SENT_ONCE_LIVE));

  let timer = null;
  let latest = 0;
  let chosen = 'none';
  const kind = () => chosen;

  function showPlan(answer) {
    preview.replaceChildren();
    const k = kind();
    if (k === 'card') {
      const post = (answer.posts || [])[0];
      count.textContent = `${post ? post.count : 0} / ${LIMIT}`;
      const card = post?.card;
      if (card) {
        const c = el('div', { class: 'bsky-share-card' });
        c.append(el('strong', {}, card.title || ''), el('span', {}, card.description || ''), el('small', {}, card.uri || ''));
        preview.append(c);
      }
    } else if (k === 'thread') {
      const n2 = (answer.posts || []).length;
      preview.append(el('p', {}, `${n2} ${n2 === 1 ? 'post' : 'posts'}`));
    }
    for (const line of omittedLines(answer.omitted)) preview.append(el('p', { class: 'hint' }, line));
    for (const w of answer.warnings || []) preview.append(el('p', { class: 'hint' }, w));
  }

  async function refresh() {
    const k = kind();
    textWrap.hidden = k !== 'card';
    preview.replaceChildren();
    if (k === 'none') return;
    const mine = ++latest;
    let answer;
    try {
      answer = await api.previewShares(docId, { kind: k, text: k === 'card' ? box.value : '', ...(access ? { access } : {}) });
    } catch {
      if (mine === latest) preview.append(el('p', { class: 'hint' }, "Can't show the preview right now."));
      return;
    }
    if (mine === latest) showPlan(answer);
  }

  for (const [k, input] of Object.entries(radios)) {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      chosen = k;
      for (const [other, o] of Object.entries(radios)) if (other !== k) o.checked = false;
      clearTimeout(timer);
      latest += 1;
      refresh();
    });
  }
  box.addEventListener('input', () => {
    count.textContent = `${[...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(box.value)].length} / ${LIMIT}`;
    clearTimeout(timer);
    timer = setTimeout(refresh, delayMs);
  });

  return {
    el: root,
    state() {
      const k = kind();
      if (k === 'card') return { kind: 'card', text: box.value };
      return { kind: k };
    },
  };
}

/**
 * Whether a refused call should ask "Publish anyway?": only a first Publish of a short post, once.
 * @param {{ action: string, err: { status?: number, data?: Object }, share?: { kind?: string, later?: boolean }|null }} o
 */
export function asksPublishAnyway({ action, err, share }) {
  return action === 'publish' && err?.status === 409 && err.data?.error === 'bluesky' && share?.kind === 'short' && !share.later;
}

/** The status line when an Update went on the site but Bluesky refused the edit. */
export const updateRefusedLine = (message) => `Not updated. Bluesky didn't take the edit: ${String(message || 'it could not be sent').replace(/\.+$/, '')}.`;
