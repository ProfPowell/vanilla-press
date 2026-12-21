/**
 * The site page's "Not sent yet" list: Bluesky posts that were kept, not sent
 * (the send failed, or the owner chose "Publish anyway"). Each row can be sent
 * now or dropped. A post that went out but whose article record is missing
 * shows as "Article record missing" with Retry. Hidden when there are none.
 *
 * @module not-sent-yet
 */

import { api, h } from './app-api.js';

const KINDS = { short: 'Short post', card: 'Link card', thread: 'Thread' };

/** The text to show for a refused or failed call (a Bluesky refusal carries its own `message`). */
const errorText = (err) => (err.data?.error === 'bluesky' && err.data.message) || err.message;

/**
 * @param {{ siteId: string, root: HTMLElement }} o - root: the section (with its heading) holding `[data-not-sent-list]`
 * @returns {{ refresh: () => Promise<void> }}
 */
export function initNotSentYet({ siteId, root }) {
  const base = `/api/sites/${encodeURIComponent(siteId)}/shares`;
  const ul = root.querySelector('[data-not-sent-list]');
  /** Row errors survive a refresh: id -> text. */
  const errors = new Map();
  /** A message about the list as a whole (a Drop that stood but didn't reach the site); kept until the next action. */
  const notice = document.createElement('p');
  notice.className = 'not-sent-error';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  ul.after(notice);

  function render(shares) {
    for (const id of [...errors.keys()]) if (!shares.some((s) => s.id === id)) errors.delete(id);
    root.hidden = shares.length === 0 && notice.hidden;
    ul.replaceChildren(...shares.map((s) => {
      const failure = errors.get(s.id) || s.error || '';
      const note = h('p', { class: 'not-sent-error', role: 'status' }, failure);
      const missing = s.status === 'sent' && s.docStatus === 'failed';
      const buttons = missing
        ? [['retry-article', h('button', { type: 'button' }, 'Retry')]]
        : [['send', h('button', { type: 'button' }, 'Send')], ['drop', h('button', { type: 'button' }, 'Drop')]];
      const act = (verb) => async () => {
        for (const [, b] of buttons) b.disabled = true;
        notice.hidden = true;
        try {
          await api(`${base}/${encodeURIComponent(s.id)}/${verb}`, { method: 'POST' });
          errors.delete(s.id);
        } catch (err) {
          if (verb === 'drop' && err.data?.share?.status === 'dropped') {
            // The drop stands; only committing the syndication file failed.
            notice.textContent = `Dropped, but the site wasn't updated: ${err.message.replace(/\.$/, '')}. Publish or Update any post to retry.`;
            notice.hidden = false;
          } else errors.set(s.id, errorText(err));
        }
        await refresh();
      };
      for (const [verb, b] of buttons) b.addEventListener('click', act(verb));
      return h('li', { 'data-share': s.id },
        h('span', { class: 'not-sent-main' },
          h('span', { class: 'post-title' }, s.title || ''),
          h('span', { class: 'post-path' }, missing ? 'Article record missing' : KINDS[s.kind] || s.kind),
          note),
        h('span', { class: 'actions' }, ...buttons.map(([, b]) => b)));
    }));
  }

  async function refresh() {
    try {
      const { shares } = await api(`${base}/pending`);
      render(shares || []);
    } catch {
      // The list is a convenience: leave it as it was
    }
  }

  return { refresh };
}
