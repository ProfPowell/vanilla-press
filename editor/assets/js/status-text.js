/**
 * The status bar's texts (save state, GitHub, counts, live state). Pure: no DOM.
 * @module editor/status-text
 */

import { countText } from './short-post.js';

const SAVE = {
  saving: 'Saving…',
  saved: 'Saved',
  unsaved: 'Unsaved',
  conflict: 'Changed on disk: see Settings',
  error: 'Not saved',
};

/**
 * The save item. A save's notices (what it changed) follow `Saved`; an error's
 * message is shown as it is (today's wording).
 * @param {'saving'|'saved'|'unsaved'|'error'|'conflict'} state
 * @param {string} [message]
 * @returns {string}
 */
export function saveText(state, message) {
  if (state === 'error' || state === 'conflict') return message || SAVE[state];
  const base = SAVE[state] || '';
  return state === 'saved' && message ? `${base} · ${message}` : base;
}

/**
 * The GitHub item ('' for none: `vp serve`, or not known yet).
 * @param {'connected'|'not-connected'|'not-pushed'|'error'|null} state
 * @param {string} [message] - the backup's error
 * @returns {string}
 */
export function gitHubText(state, message) {
  switch (state) {
    case 'connected': return 'GitHub: connected';
    case 'not-connected': return 'GitHub: not connected';
    case 'not-pushed': return 'GitHub: not pushed';
    case 'error': return `Saved, but not backed up: ${message || 'the push failed'}`;
    default: return '';
  }
}

const RESTRICTED = { friends: 'Live (friends)', private: 'Live (private)' };

/**
 * The live item, far right ('' for none: `vp serve`). A friends-only or private
 * page that is live says so; one with edits since adds `· changes not yet updated`.
 * @param {'draft'|'live'|'live-changed'|null} state
 * @param {string} [access] - meta.access
 * @returns {string}
 */
export function liveText(state, access) {
  if (state === 'draft') return 'Draft';
  if (state !== 'live' && state !== 'live-changed') return '';
  const live = RESTRICTED[access] || 'Live';
  return state === 'live-changed' ? `${live} · changes not yet updated` : live;
}

const number = (n) => Number(n || 0).toLocaleString('en-US');
const unit = (n, one) => (n === 1 ? one : `${one}s`);

/** `2,140 words`, or with a selection `84 of 2,140 words`. */
function count(total, selected, one) {
  const text = `${number(total)} ${unit(total, one)}`; // `1 of 7 words`: the total's plural
  return selected == null ? text : `${number(selected)} of ${text}`;
}

/**
 * The counts item: words, characters, then the reading time (from 1 minute)
 * or, for a note, its Bluesky count (`287 / 300`).
 * @param {{ words: number, characters: number, minutes: number,
 *   selection?: { words: number, characters: number }|null, bluesky?: number|null }} stats - bluesky:
 *   a note's count (null while it is not known: no third part); absent for anything else
 * @returns {string}
 */
export function countsText({ words, characters, minutes, selection, bluesky }) {
  const parts = [
    count(words, selection?.words, 'word'),
    count(characters, selection?.characters, 'character'),
  ];
  if (typeof bluesky === 'number') parts.push(countText(bluesky));
  else if (bluesky === undefined && minutes >= 1) parts.push(`${minutes} min read`); // null: a note whose count is not in yet
  return parts.join(' · ');
}
