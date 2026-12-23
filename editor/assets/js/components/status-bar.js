/**
 * <status-bar> — one quiet line at the bottom of the editor window: the save
 * state, GitHub (the app only), the document's counts and, far right, whether
 * the page is live (the app only). Red only for problems (`error` class).
 * Light DOM; all text set with textContent. The save item is never hidden
 * (its live region stays in the page); the others hide when empty.
 *
 * - `setSave(state, message?)` — 'saving' | 'saved' | 'unsaved' | 'error' | 'conflict'
 * - `setGitHub(state, message?)` — 'connected' | 'not-connected' | 'not-pushed' | 'error' | null (hidden)
 * - `setCounts({ words, characters, minutes, selection?, bluesky? })`
 * - `setLive(state, access?)` — 'draft' | 'live' | 'live-changed' | null (hidden)
 *
 * @module editor/components/status-bar
 */

import { saveText, gitHubText, countsText, liveText } from '../status-text.js';

function item(name, attrs = {}) {
  const el = document.createElement('span');
  el.className = `status-item status-${name}`;
  el.setAttribute(`data-status-${name}`, '');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

export class StatusBar extends HTMLElement {
  connectedCallback() {
    if (this.querySelector('[data-status-save]')) return;
    this.#save = item('save', { role: 'status', 'aria-live': 'polite' });
    this.#github = item('github');
    this.#counts = item('counts');
    this.#live = item('live');
    this.#github.hidden = true;
    this.#counts.hidden = true;
    this.#live.hidden = true;
    const spacer = document.createElement('span');
    spacer.className = 'status-spacer';
    this.append(this.#save, this.#github, this.#counts, spacer, this.#live);
  }

  #save = null;
  #github = null;
  #counts = null;
  #live = null;

  #set(el, text, error = false) {
    if (!el) return;
    el.textContent = text;
    el.hidden = !text;
    el.classList.toggle('error', error);
    this.#separate();
  }

  /** A dot (`data-sep`) before each shown left-hand item but the first one shown. */
  #separate() {
    let first = true;
    for (const el of [this.#save, this.#github, this.#counts]) {
      const shown = !el.hidden && el.textContent !== '';
      el.toggleAttribute('data-sep', shown && !first);
      if (shown) first = false;
    }
  }

  /** @param {'saving'|'saved'|'unsaved'|'error'|'conflict'} state @param {string} [message] */
  setSave(state, message) {
    this.connectedCallback();
    this.#set(this.#save, saveText(state, message), state === 'error' || state === 'conflict');
    this.#save.hidden = false; // the status region stays in the page
  }

  /** @param {'connected'|'not-connected'|'not-pushed'|'error'|null} state @param {string} [message] */
  setGitHub(state, message) {
    this.connectedCallback();
    this.#set(this.#github, gitHubText(state, message), state === 'not-pushed' || state === 'error');
  }

  /** @param {{ words: number, characters: number, minutes: number, selection?: Object, bluesky?: number }} stats */
  setCounts(stats) {
    this.connectedCallback();
    this.#set(this.#counts, stats ? countsText(stats) : '');
  }

  /** @param {'draft'|'live'|'live-changed'|null} state @param {string} [access] */
  setLive(state, access) {
    this.connectedCallback();
    this.#set(this.#live, liveText(state, access));
  }
}

customElements.define('status-bar', StatusBar);
