/**
 * The phone's "Look up" row: scan a barcode or type an ISBN, barcode or title,
 * tap a match, and the item form fills (empty places only). Kept apart from
 * capture.js so it can be tested in a DOM; the page passes in what it owns.
 * @module phone/lookup-row
 */

const CREDIT_KEYS = ['name', 'url', 'site', 'siteUrl', 'license', 'licenseUrl', 'adapted'];
const PLAIN_SITE = { IGDB: 'the game database', UPCitemdb: 'the barcode lookup' };
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

/** Only the keys POST /media accepts in a credit. */
export function cleanCredit(credit) {
  const out = {};
  for (const k of CREDIT_KEYS) if (credit && credit[k] !== undefined && credit[k] !== null && credit[k] !== '') out[k] = credit[k];
  return out;
}

/**
 * @param {object} o
 * @param {string} o.base `/phone/api/sites/<id>/catalogs/<id>/lookup`
 * @param {'books'|'games'|null} o.kind
 * @param {() => object} o.getDesign
 * @param {object} o.draft the form's draft; filled in place
 * @param {Function} o.fill fillFromMatch
 * @param {(out: {filled: string[]}) => void} [o.onFilled] redraw the form after the draft changed
 * @param {() => void} [o.onCoverAdded] the draft's photos changed because a cover was stored
 * @param {(file: File, credit: object, alt: string) => Promise<string>} o.upload stores a cover, returns its filename
 * @param {(msg: string) => void} [o.onUnpaired]
 * @param {string} [o.scanLabel] the photo button's words
 * @param {string} [o.pickClass] the photo button's classes
 * @param {string|null} [o.capture] the file input's capture hint; null for none (the Mac)
 * @returns {{el: HTMLElement, beforeSave: () => Promise<{warning?: string}>}|null}
 */
export function createLookupRow({ base, kind, getDesign, draft, fill, onFilled = () => {}, onCoverAdded = () => {}, upload, onUnpaired = () => {}, scanLabel = 'Scan barcode', pickClass = 'phone-button phone-pick', capture = 'environment' }) {
  if (!kind) return null;
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const coverUrl = (m) => `${base}/cover/${encodeURIComponent(m.source)}/${encodeURIComponent(m.id)}`;

  let chosen = null; // the match whose cover may be saved
  let busy = false;

  const status = h('p', { class: 'phone-status', role: 'status', id: 'lookup-status' });
  // Failures show here, beside the row, not in the form's own error line (which can be off-screen).
  const error = h('p', { class: 'phone-error error', role: 'alert', id: 'lookup-error', hidden: true });
  const setError = (msg) => { error.textContent = msg || ''; error.hidden = !msg; };
  const results = h('div', { id: 'lookup-results', class: 'phone-lookup-results' });
  const note = h('p', { class: 'phone-hint', id: 'lookup-note' });
  const filled = h('div', { id: 'lookup-filled', class: 'phone-hint', role: 'status' });
  const coverBox = h('div', { id: 'lookup-cover', class: 'phone-lookup-cover', hidden: true });
  const text = h('input', {
    id: 'lookup-text', type: 'text', placeholder: 'ISBN, barcode or title…', 'aria-label': 'ISBN, barcode or title',
    enterkeyhint: 'search', autocomplete: 'off',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } },
  });
  const searchButton = h('button', { type: 'button', id: 'lookup-search', onclick: () => search() }, 'Search');
  const scan = h('input', { type: 'file', accept: 'image/*', capture, onchange: () => scanPhoto() });

  async function ask(body) {
    if (busy) return;
    busy = true; setError(''); status.textContent = 'Looking…';
    try {
      const res = await fetch(base, {
        method: 'POST', credentials: 'same-origin',
        headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
      let data = null;
      try { data = await res.json(); } catch { /* no body */ }
      if (res.status === 401) { onUnpaired(data?.error || 'This phone isn’t paired.'); return; }
      if (!res.ok) { results.replaceChildren(); note.textContent = ''; setError(data?.error || `Look up failed (${res.status}).`); return; }
      showMatches(data);
    } catch (err) {
      setError(err.message || 'Look up failed.');
    } finally {
      busy = false; status.textContent = '';
    }
  }

  function search() {
    const query = text.value.trim();
    if (!query) return;
    return ask({ query });
  }
  function scanPhoto() { return sendPhoto(scan.files?.[0], true); }
  function sendPhoto(file, clear) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file, file.name || 'barcode.jpg');
    const done = ask(form);
    if (clear) { try { scan.value = ''; } catch { /* some engines refuse */ } }
    return done;
  }

  function showMatches(data) {
    const matches = data?.matches || [];
    note.textContent = data?.note || '';
    if (!matches.length) {
      results.replaceChildren(...(data?.note ? [] : [h('p', { class: 'phone-hint' }, 'Nothing found. Try the title, or fill it in by hand.')]));
      return;
    }
    results.replaceChildren(...matches.map((m) => h('button', { type: 'button', class: 'phone-lookup-match', onclick: () => pickMatch(m) },
      m.hasCover ? h('img', { src: coverUrl(m), alt: '', loading: 'lazy' }) : h('span', { class: 'phone-thumb-empty' }),
      h('span', {}, h('strong', {}, m.title), h('span', { class: 'phone-meta' }, m.line || '')))));
  }

  function pickMatch(m) {
    const out = fill(getDesign(), draft, m);
    Object.assign(draft, out.draft);
    onFilled(out);
    const site = PLAIN_SITE[m.credit?.site] || m.credit?.site || 'the lookup';
    const lines = [h('p', {}, out.filled.length
      ? `Filled from ${site}: ${out.filled.map((l) => l.toLowerCase()).join(', ')}. Check them, then Save.`
      : `Nothing new to fill from ${site}.`)];
    if (out.notInLists.length) lines.push(h('p', {}, `Not in your lists: ${out.notInLists.join(', ')}`));
    if (out.unsure.length) lines.push(h('p', {}, `Not sure which: ${out.unsure.join(', ')}`));
    filled.replaceChildren(...lines);
    if (m.hasCover) {
      chosen = m;
      const empty = !(draft.photos || []).length;
      coverBox.replaceChildren(
        h('img', { src: coverUrl(m), alt: `Cover of ${m.title}` }),
        h('label', { class: 'phone-check' }, h('input', { type: 'checkbox', id: 'use-cover', checked: empty }), ' Use this cover'));
      coverBox.hidden = false;
    } else {
      chosen = null;
      coverBox.replaceChildren();
      coverBox.hidden = true;
    }
  }

  /** On Save: store the ticked cover and put it first. A failed cover never stops the item saving. */
  async function beforeSave() {
    const box = coverBox.querySelector('#use-cover');
    if (!chosen || !box || !box.checked) return {};
    const m = chosen;
    try {
      const res = await fetch(coverUrl(m), { credentials: 'same-origin' });
      if (res.status === 401) throw new Error('This phone isn’t paired.');
      if (!res.ok) {
        let data = null;
        try { data = await res.json(); } catch { /* no body */ }
        throw new Error(data?.error || `the cover didn’t load (${res.status}).`);
      }
      let credit = m.credit;
      try { credit = JSON.parse(decodeURIComponent(res.headers.get('X-Cover-Credit'))); } catch { /* use the match's own */ }
      const blob = await res.blob();
      const type = blob.type || res.headers.get('Content-Type') || 'image/jpeg';
      const file = new File([blob], `cover-${m.source}-${m.id}.${EXT[type] || 'jpg'}`, { type });
      const name = await upload(file, cleanCredit(credit), `Cover of ${m.title}`);
      draft.photos = [{ file: name, main: true }, ...(draft.photos || []).map((p) => ({ ...p, main: false }))];
      chosen = null; coverBox.replaceChildren(); coverBox.hidden = true;
      onCoverAdded();
      return {};
    } catch (err) {
      return { warning: `Saved without the cover: ${err.message}` };
    }
  }

  const el = h('section', { id: 'lookup', class: 'phone-lookup', 'aria-label': 'Look up' },
    h('h2', {}, 'Look up'),
    h('div', { class: 'phone-row' },
      h('label', { class: pickClass }, scanLabel, scan),
      text, searchButton),
    status, error, results, note, filled, coverBox);
  // A photo dropped on the row is read like a chosen one; anything else is ignored.
  el.addEventListener('dragover', (e) => e.preventDefault());
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = [...(e.dataTransfer?.files || [])].find((f) => /^image\//.test(f.type));
    if (file) sendPhoto(file, false);
  });
  return { el, beforeSave };
}
