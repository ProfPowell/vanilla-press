/**
 * The example picker: a modal <dialog> listing a site's example files, with a
 * filter box. `openExamplePicker({ filter, current, title })` resolves with the
 * chosen address, or null when closed. The list is the site's, read when it opens.
 *
 * @module editor/components/example-picker
 */

import { listExamples } from '../examples-client.js';

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

/**
 * @param {{ filter?: (address: string) => boolean, current?: string, title?: string }} [opts]
 * @returns {Promise<string|null>}
 */
export function openExamplePicker({ filter = () => true, current = '', title = 'Choose an example' } = {}) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const search = el('input', { type: 'search', class: 'example-picker-filter', 'aria-label': 'Filter examples', placeholder: 'Filter…' });
    const status = el('p', { class: 'example-picker-status', role: 'status' }, 'Loading…');
    const list = el('ul', { class: 'example-picker-list', 'aria-label': 'Example files' });
    const dialog = el('dialog', { class: 'example-picker', 'aria-labelledby': 'example-picker-title' },
      el('header', { class: 'example-picker-header' },
        el('h2', { id: 'example-picker-title' }, title),
        el('button', { type: 'button', class: 'example-picker-close', onclick: () => finish(null) }, 'Close')),
      search, status, list);

    let addresses = [];
    const finish = (value) => {
      dialog.close?.();
      dialog.remove();
      if (opener?.isConnected) opener.focus?.();
      resolve(value);
    };
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const shown = addresses.filter((a) => !q || a.toLowerCase().includes(q));
      list.replaceChildren(...shown.map((a) => {
        const button = el('button', { type: 'button', class: 'example-picker-item' }, a);
        if (a === current) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => finish(a));
        return el('li', {}, button);
      }));
      status.textContent = shown.length ? '' : addresses.length ? 'No example matches.' : 'This site has no example files for this block.';
    };
    search.addEventListener('input', draw);
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    document.body.appendChild(dialog);
    dialog.showModal();

    listExamples().then(
      (res) => {
        addresses = (res?.files || []).map((f) => f.address).filter(filter).sort();
        draw();
        if (res?.truncated) status.textContent = `${status.textContent} The list is cut short.`.trim();
      },
      (err) => { status.textContent = `Couldn't load the examples: ${err.message}`; },
    );
  });
}
