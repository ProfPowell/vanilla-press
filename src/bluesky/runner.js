/**
 * Waits for a published page to be live, then sends its link card or thread.
 * In-process only: a wait is lost when VP quits, and the server disarms every
 * share when it opens a site (disarmAll), so nothing is sent by itself after a restart.
 *
 * @module bluesky/runner
 */

import { getShare, updateShare } from './shares.js';
import { sendShare } from './sender.js';
import { blueskyMessage } from './account.js';

export const NOT_LIVE = 'The page was not live yet, so nothing was sent.';
export const NOT_PUBLIC = 'The post is no longer public, so nothing was sent.';

const WAITING = new Set(['reserved', 'failed']);

/**
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   openClient: () => Promise<import('./client.js').BlueskyClient>,
 *   checkLive: (target: { url: string, expectedText: string }) => Promise<boolean>,
 *   readMedia: (src: string) => Promise<{ bytes: Uint8Array, mimeType: string }>,
 *   intervalMs?: number, maxMs?: number,
 *   setTimer?: (fn: () => any, ms: number) => any, clearTimer?: (h: any) => void, now?: () => number,
 *   onSent?: (share: import('./shares.js').Share) => void,
 *   shareable?: (docId: string) => boolean,
 *   article?: (docId: string) => Promise<import('./sender.js').Article|null>,
 * }} opts - shareable: whether the document is still published and public, checked right before sending;
 *   article: what the card or thread's standard.site records say, read right before sending
 */
export function createShareRunner({
  db, openClient, checkLive, readMedia, intervalMs = 10_000, maxMs = 300_000,
  setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, onSent = () => {}, shareable = () => true, article = async () => null,
}) {
  /** shareId -> { timer, until, target } */
  const waits = new Map();
  /** Polls running now. */
  const running = new Set();

  const still = (id, wait) => waits.get(id) === wait;

  function schedule(id, wait) {
    wait.timer = setTimer(() => {
      const p = poll(id, wait).catch((err) => console.warn(`Bluesky share ${id}: ${err.message}`));
      running.add(p);
      return p.finally(() => running.delete(p));
    }, intervalMs);
  }

  async function poll(id, wait) {
    if (!still(id, wait)) return;
    const share = getShare(db, id);
    if (!share || !WAITING.has(share.status) || !share.armed) { waits.delete(id); return; }
    let live = false;
    try { live = await checkLive(wait.target); } catch { live = false; }
    if (!still(id, wait)) return;
    if (!live) {
      if (now() >= wait.until) {
        waits.delete(id);
        updateShare(db, id, { armed: false, error: NOT_LIVE });
        return;
      }
      schedule(id, wait);
      return;
    }
    waits.delete(id);
    // The page may still be live while the post was made friends-only or private since.
    if (!shareable(share.docId)) {
      updateShare(db, id, { armed: false, error: NOT_PUBLIC });
      return;
    }
    try {
      const client = await openClient();
      await sendShare({ db, share, client, readMedia, article: (await article(share.docId)) || undefined });
    } catch (err) {
      // Dropped (or sent) meanwhile: keep what it is now.
      const latest = getShare(db, id);
      if (latest && WAITING.has(latest.status)) updateShare(db, id, { status: 'failed', error: blueskyMessage(err) });
    }
    const done = updateShare(db, id, { armed: false });
    if (done && done.status === 'sent') onSent(done);
  }

  return {
    /**
     * Wait for `url` to show `expectedText`, then send the share. Arming a share
     * that is waiting already starts its wait again.
     * @param {string} shareId
     * @param {{ url: string, expectedText: string }} target
     */
    arm(shareId, target) {
      const old = waits.get(shareId);
      if (old) clearTimer(old.timer);
      const wait = { timer: null, until: now() + maxMs, target };
      waits.set(shareId, wait);
      updateShare(db, shareId, { armed: true, error: null });
      schedule(shareId, wait);
    },
    /** Stop waiting for a share and disarm it. */
    cancel(shareId) {
      const wait = waits.get(shareId);
      if (wait) clearTimer(wait.timer);
      waits.delete(shareId);
      if (getShare(db, shareId)) updateShare(db, shareId, { armed: false });
    },
    /** Whether a share is waiting. */
    waiting: (shareId) => waits.has(shareId),
    /** Resolves when no poll is running. */
    async idle() { while (running.size) await Promise.all([...running]); },
    /** Stop every wait (the database is left as it is: the next start disarms). */
    close() {
      for (const wait of waits.values()) clearTimer(wait.timer);
      waits.clear();
    },
  };
}
