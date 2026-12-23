/**
 * <save-bar> — a full-width strip under the editor header that keeps a save
 * problem (or an offer to restore unsaved local work) on screen until it is
 * resolved.
 *
 * `show({ tone, text, actions })` — tone is 'error' (role="alert"), 'warn' or
 * 'info' (role="status"). Each action is `{ label, run }`; the bar stays up
 * after an action unless its `run` calls `clear()`.
 * `showRestore(offer, { differences, onRestore, onRestoreAsNew, onDiscard })`
 * — offer is `{ kind: 'restore' | 'stale', at }`. Its buttons run once and
 * then hide the bar. "Show differences" toggles a list of `differences`.
 * `notify({ tone, text, details?, link? })` — one result message: tone is
 * 'done' (clears itself after 6000 ms), 'info', 'warn' or 'error' (these stay
 * until dismissed or replaced). A new notify replaces the last. `details` is a
 * list of lines (or a log string, shown in a <pre>), expandable; `link` is a URL shown after the text.
 * A save problem or restore offer wins: a notify during one waits (the latest
 * one) and shows when `clear()` ends the problem.
 * `clear()` ends the save problem or offer (a waiting notify then shows).
 * `clearNotice(key?)` drops the notify (only the one with `key`, when given). All text is set with textContent.
 *
 * @module editor/components/save-bar
 */

/** How long a 'done' notify stays. */
export const DONE_CLEAR_MS = 6000;

const UNITS = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];

/**
 * "2 minutes ago" for an ISO time.
 * @param {string} iso
 * @param {number} [now] ms since epoch (for tests)
 * @returns {string}
 */
export function relativeTime(iso, now = Date.now()) {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (Number.isNaN(seconds)) return 'earlier';
  const fmt = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size || unit === 'second') return fmt.format(Math.round(seconds / size), unit);
  }
  return 'earlier';
}

export class SaveBar extends HTMLElement {
  /** Draws the save problem or offer on screen (null when none). */
  #problem = null;
  /** The waiting or shown result message (null when none). */
  #note = null;
  #timer = null;

  /** @param {{tone: 'error'|'warn'|'info', text: string, actions?: {label: string, run: () => void}[]}} spec */
  show({ tone, text, actions = [] }) {
    this.#problem = () => this.#render(tone, text, actions.map((a) => ({ label: a.label, run: a.run, hide: false })));
    this.#draw();
  }

  /**
   * A result message (Published, Preview failed, a build log).
   * @param {{tone: 'done'|'info'|'warn'|'error', text: string, details?: string[]|string, link?: string, key?: string}} spec
   *   `key` names the message so `clearNotice(key)` drops only that one.
   */
  notify({ tone, text, details = [], link, key }) {
    this.#note = { tone, text, details, link, key };
    this.#draw();
  }

  /**
   * Drop the result message (shown or waiting).
   * @param {string} [key] - only when the message has this key
   */
  clearNotice(key) {
    if (key !== undefined && this.#note?.key !== key) return;
    this.#note = null;
    this.#draw();
  }

  /**
   * @param {{kind: 'restore'|'stale', at: string}} offer
   * @param {{differences?: string[], onRestore?: Function, onRestoreAsNew?: Function, onDiscard?: Function, now?: number}} handlers
   */
  showRestore(offer, { differences = [], onRestore, onRestoreAsNew, onDiscard, now } = {}) {
    const when = relativeTime(offer.at, now);
    const act = (label, run) => ({ label, run, hide: true });
    if (offer.kind === 'stale') {
      this.#problem = () => this.#render('warn', `Unsaved changes from ${when}, made before this post was changed elsewhere`,
        [act('Restore as a new draft', onRestoreAsNew), act('Discard', onDiscard)]);
      this.#draw();
      return;
    }
    const actions = [act('Restore', onRestore)];
    if (differences.length) actions.push({ label: 'Show differences', diff: true });
    actions.push(act('Discard', onDiscard));
    this.#problem = () => this.#render('info', `Unsaved changes from ${when}`, actions, differences);
    this.#draw();
  }

  /** End the save problem or offer; a waiting result message shows now. */
  clear() {
    this.#problem = null;
    this.#draw();
  }

  /** Show the problem if there is one, else the result message, else nothing. */
  #draw() {
    clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#problem) return this.#problem();
    if (!this.#note) return this.#hide();
    const note = this.#note;
    const actions = [{ label: 'Dismiss', run: () => this.clearNotice() }];
    if (note.details.length) actions.unshift({ label: 'Details', diff: true });
    this.#render(note.tone, note.text, actions, note.details, note.link);
    this.setAttribute('data-kind', 'notice');
    if (note.tone === 'done') {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        if (this.#note === note) this.clearNotice();
      }, DONE_CLEAR_MS);
    }
  }

  #hide() {
    this.hidden = true;
    this.replaceChildren();
    this.removeAttribute('role');
    this.removeAttribute('data-tone');
    this.removeAttribute('data-kind');
  }

  #render(tone, text, actions, differences = [], link) {
    this.replaceChildren();
    this.removeAttribute('data-kind');
    this.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    this.setAttribute('data-tone', tone);
    const row = document.createElement('div');
    row.className = 'save-bar-row';
    const p = document.createElement('p');
    p.className = 'save-bar-text';
    p.textContent = text;
    if (link) {
      const a = document.createElement('a');
      a.href = link;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = link;
      p.append(' ', a);
    }
    row.append(p);
    let list = null;
    if (typeof differences === 'string' && differences) {
      // A log: monospace, indentation kept
      list = document.createElement('pre');
      list.className = 'save-bar-log';
      list.hidden = true;
      list.textContent = differences;
    } else if (differences.length) {
      list = document.createElement('ul');
      list.className = 'save-bar-differences';
      list.hidden = true;
      for (const line of differences) {
        const li = document.createElement('li');
        li.textContent = line;
        list.append(li);
      }
    }
    for (const a of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary';
      btn.textContent = a.label;
      if (a.diff) {
        btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', () => {
          const open = list.hidden;
          list.hidden = !open;
          btn.setAttribute('aria-expanded', String(open));
        });
      } else {
        btn.addEventListener('click', () => {
          a.run?.();
          if (a.hide) this.clear();
        });
      }
      row.append(btn);
    }
    this.append(row);
    if (list) this.append(list);
    this.hidden = false;
  }
}

if (!customElements.get('save-bar')) customElements.define('save-bar', SaveBar);
