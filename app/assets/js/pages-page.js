/**
 * The Pages section: every page of the site by address, and New page.
 * Renders and wires events; the ordering and wording are in pages-view.js.
 * @module pages-page
 */
import { api, h, listLayoutFiles } from './app-api.js';
import { openDialog } from './theme-dialogs.js';
import { pageTree, pageRowModel, suggestAddress } from './pages-view.js';
import { HOME_SLUG, isValidAddress } from '../../../src/sync/paths.js';

const ADDRESS_HELP = 'Use lowercase letters, numbers and hyphens, with / between folders.';

/**
 * @param {{ siteId: string, root: HTMLElement }} opts
 * @returns {{ refresh: () => Promise<void>, show: () => Promise<void>, hide: () => Promise<void> }}
 */
export function initPagesSection({ siteId, root }) {
  const $ = (id) => root.querySelector(`#${id}`);
  const base = `/api/sites/${encodeURIComponent(siteId)}`;
  const editorUrl = (docId) => `/editor/?site=${encodeURIComponent(siteId)}#doc-${encodeURIComponent(docId)}`;
  let rows = [];

  const showError = (message) => {
    $('pages-error').textContent = message || '';
    $('pages-error').hidden = !message;
  };

  const indent = (r) => ({ style: `margin-inline-start: ${r.depth * 1.5}rem` });

  function pageRow(r) {
    const m = pageRowModel(r.doc);
    return h('li', { 'data-address': r.address, ...indent(r) },
      h('a', { href: editorUrl(r.doc.id) },
        h('span', { class: 'post-main' },
          h('span', { class: 'post-title' }, m.title),
          h('span', { class: 'post-path' }, m.url)),
        h('span', { class: 'post-side' },
          h('span', { class: 'post-status', 'data-state': m.statusText.toLowerCase() },
            h('span', { class: 'dot', 'aria-hidden': 'true' }), m.statusText),
          h('span', { class: 'date' }, m.layout))));
  }

  function folderRow(r) {
    const button = h('button', { type: 'button', 'data-new-here': r.address }, 'New page here');
    button.addEventListener('click', () => openNewDialog({ opener: button, folder: r.address }));
    return h('li', { 'data-address': r.address, 'data-folder': 'true', ...indent(r) },
      h('div', { class: 'post-row' },
        h('span', { class: 'post-main' },
          h('span', { class: 'post-title' }, r.address.split('/').pop()),
          h('span', { class: 'post-path' }, `/${r.address}/`)),
        button));
  }

  function render() {
    $('pages-list').replaceChildren(...rows.map((r) => (r.doc ? pageRow(r) : folderRow(r))));
    $('pages-empty').hidden = rows.length > 0;
  }

  async function refresh() {
    try {
      rows = pageTree(await api(`${base}/documents`));
      render();
      showError('');
    } catch (err) {
      showError(err.message);
    }
  }

  /** The site's layouts for the Layout select; `page` is always offered, and is the default. */
  async function layoutChoices() {
    let layouts = [];
    try {
      const listing = await listLayoutFiles(siteId);
      layouts = (listing?.layouts || []).filter((l) => !l.kind || l.kind === 'layout');
    } catch { /* the select still offers page */ }
    const choices = layouts.map((l) => ({ value: l.name, text: l.label || l.name }));
    if (!choices.some((c) => c.value === 'page')) choices.unshift({ value: 'page', text: 'page' });
    return choices;
  }

  let addressTouched = false;
  async function openNewDialog({ opener, folder = '' }) {
    const title = $('pages-new-title');
    const address = $('pages-new-address');
    const layout = $('pages-new-layout');
    const choices = await layoutChoices();
    layout.replaceChildren(...choices.map((c) => h('option', { value: c.value, selected: c.value === 'page' }, c.text)));
    title.value = '';
    address.value = suggestAddress('', folder);
    addressTouched = false;
    title.oninput = () => { if (!addressTouched) address.value = suggestAddress(title.value, folder); };
    address.oninput = () => { addressTouched = true; };
    openDialog($('pages-new-dialog'), {
      opener, fallback: $('pages-new'), first: title, error: $('pages-new-error'), ok: $('pages-new-ok'),
      busyText: 'Creating…',
      submit: async () => {
        const name = title.value.trim();
        if (!name) return 'Give the page a title.';
        const slug = address.value.trim().replace(/^\/+|\/+$/g, '');
        if (!slug) return `Give the page an address, or ${HOME_SLUG} for the home page.`;
        if (!isValidAddress(slug)) return ADDRESS_HELP;
        const pickedLayout = [...layout.querySelectorAll('option')].find((o) => o.selected)?.value ?? 'page';
        const doc = await api(`${base}/documents`, {
          method: 'POST',
          body: {
            meta: { title: name, slug, collection: 'pages', status: 'draft', layout: pickedLayout },
            blocks: [{ type: 'paragraph', children: [] }],
          },
        });
        location.href = editorUrl(doc.id);
      },
    });
  }

  $('pages-new').addEventListener('click', () => openNewDialog({ opener: $('pages-new') }));

  return { refresh, show: refresh, hide: async () => {} };
}
