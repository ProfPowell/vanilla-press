/**
 * A save of a published page refused because a page Vanilla Press didn't
 * make is at its address (409 `take-over`): ask; Replace sends it again with
 * `takeOver: true`. Cancel puts the stored address back and saves the rest of
 * the edit there. When the stored address itself is the refused one (its
 * page lost Vanilla Press's mark), nothing is saved and auto-save holds that
 * address without asking again until it changes; Publish / Update (`forget`) ask again.
 *
 * @module editor/take-over-save
 */

import { withTakeOver, TAKE_OVER_DECLINED } from './site-context.js';

/**
 * @param {{
 *   ask: (question: { heading: string, body: string, confirm: string, url: string }) => Promise<boolean>,
 *   getDocument: (docId: string) => Promise<{ meta: { slug: string } }>,
 *   currentDocId: () => string|null,
 *   keepSlug: (slug: string) => void,
 *   addNote: (text: string) => void,
 *   showError: (text: string) => void,
 *   saveAgain: () => Promise<boolean>,
 * }} deps - `keepSlug` puts the slug in the meta and shows it in the Address field (even when focused)
 */
export function createTakeOverSave({ ask, getDocument, currentDocId, keepSlug, addNote, showError, saveAgain }) {
  /** The document whose question is open: its other saves wait. */
  let asking = null;
  /** The stored address refused: { docId, slug, message }; auto-save holds it. */
  let held = null;

  return {
    /** Whether `docId`'s take-over question is open: its other saves wait for the answer. */
    waiting(docId) {
      return asking === docId;
    },

    /**
     * Why a save of `docId` at `slug` must not be sent (its stored address was refused), or null.
     * @param {string} docId
     * @param {string} slug
     * @returns {string|null}
     */
    blocked(docId, slug) {
      return held && held.docId === docId && held.slug === slug ? held.message : null;
    },

    /** Publish or Update was chosen: the held address is asked about again. */
    forget(docId) {
      if (held?.docId === docId) held = null;
    },

    /**
     * Send the save; on the take-over refusal ask and act on the answer.
     * @param {string} docId
     * @param {string} slug - the slug this save sends
     * @param {(extra: { takeOver?: true }) => Promise<Object>} send
     * @returns {Promise<{ saved: Object } | { done: boolean }>} saved: the server's answer; done: handled here
     */
    async save(docId, slug, send) {
      let url = '';
      const saved = await withTakeOver(send, async (question) => {
        url = question.url;
        asking = docId;
        try { return await ask(question); } finally { asking = null; }
      });
      if (saved !== TAKE_OVER_DECLINED) {
        if (held?.docId === docId) held = null;
        return { saved };
      }
      const stored = await getDocument(docId);
      if (currentDocId() !== docId) return { done: false };
      if (stored.meta.slug === slug) {
        held = {
          docId, slug,
          message: `Not saved: the page at ${url} wasn't made by Vanilla Press. Publish or Update to replace it, or change the address.`,
        };
        showError(held.message);
        return { done: false };
      }
      keepSlug(stored.meta.slug);
      addNote(`Not moved: the page at ${url} stays as it is.`);
      return { done: await saveAgain() };
    },
  };
}
