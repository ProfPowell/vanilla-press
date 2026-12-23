/**
 * The Examples section: the site's example files (read only), a filter, one file's
 * contents and where it is used. Files are changed in the editor of the owner's
 * choice ("Open in VS Code"); this page never writes. The rules live in examples-view.js.
 * @module examples-page
 */
import { api, h } from './app-api.js';
import { folderTree, filterFiles, fileDetail } from './examples-view.js';

/**
 * @param {{ siteId: string, root: HTMLElement }} opts
 * @returns {{ show: () => Promise<void>, hide: () => void }}
 */
export function initExamplesSection({ siteId, root }) {
  const base = `/api/sites/${encodeURIComponent(siteId)}/examples`;
  const $ = (id) => root.querySelector(`#${id}`);
  const editorUrl = (docId) => `/editor/?site=${encodeURIComponent(siteId)}#doc-${encodeURIComponent(docId)}`;
  let files = [];
  let selected = null;
  let query = '';

  const showError = (message) => {
    $('examples-error').textContent = message || '';
    $('examples-error').hidden = !message;
  };

  function renderNode(node) {
    const list = h('ul', { class: 'examples-tree' });
    for (const d of node.folders) {
      const details = h('details', { open: true }, h('summary', {}, `${d.name}/ `, h('span', { class: 'count' }, String(d.count))), renderNode(d));
      list.append(h('li', {}, details));
    }
    for (const f of node.files) {
      list.append(h('li', {}, h('button', {
        type: 'button', class: 'examples-file', 'data-address': f.address, 'aria-pressed': String(f.address === selected),
      }, f.name)));
    }
    return list;
  }

  function render() {
    const shown = filterFiles(files, query);
    $('examples-count').textContent = `${files.length} ${files.length === 1 ? 'file' : 'files'}`;
    $('examples-tree').replaceChildren(renderNode(folderTree(shown)));
    $('examples-empty').hidden = shown.length > 0;
    $('examples-empty-text').textContent = files.length ? 'No example matches.' : 'No example files yet. Put files in the example folders and they appear here.';
  }

  async function select(address) {
    selected = address;
    for (const b of $('examples-tree').querySelectorAll('.examples-file')) {
      b.setAttribute('aria-pressed', String(b.dataset.address === address));
    }
    const body = $('examples-detail-body');
    body.replaceChildren(h('p', {}, 'Loading...'));
    let file;
    try { file = await api(`${base}/file?path=${encodeURIComponent(address)}`); } catch (err) {
      if (selected === address) body.replaceChildren(h('p', { class: 'error' }, err.message));
      return;
    }
    if (selected !== address) return;
    const d = fileDetail(file);
    const copy = h('button', { type: 'button' }, 'Copy address');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(d.address); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; }
      setTimeout(() => { copy.textContent = 'Copy address'; }, 1500);
    });
    const actions = h('div', { class: 'actions' }, copy);
    if (d.vscode) actions.append(h('a', { class: 'button', href: d.vscode }, 'Open in VS Code'));
    const used = h('div', { class: 'examples-used' });
    body.replaceChildren(
      h('h2', {}, d.address),
      h('p', { class: 'media-summary' }, `${d.sizeText}${d.modified ? ` · modified ${d.modified}` : ''}`),
      actions,
      h('pre', { class: 'examples-text', tabindex: '0' }, d.text),
      used,
    );
    try {
      const { pages } = await api(`${base}/used?path=${encodeURIComponent(address)}`);
      if (selected !== address) return;
      used.replaceChildren(h('h3', {}, 'Used on'));
      if (!pages.length) used.append(h('p', { class: 'media-summary' }, 'No page uses this file yet.'));
      else used.append(h('ul', {}, ...pages.map((p) => h('li', {}, h('a', { href: editorUrl(p.id) }, p.title || p.id), ` (${p.collection})`))));
    } catch { /* the list is a nicety */ }
  }

  async function refresh() {
    showError('');
    try {
      const data = await api(base);
      files = data.files;
      $('examples-truncated').hidden = !data.truncated;
      $('examples-roots').textContent = data.roots.map((r) => r.dir).join(', ');
      if (selected && !files.some((f) => f.address === selected)) {
        selected = null;
        $('examples-detail-body').replaceChildren(h('p', { class: 'media-summary' }, 'Pick a file to see it.'));
      }
      render();
    } catch (err) { showError(err.message); }
  }

  $('examples-search').addEventListener('input', (e) => { query = e.target.value; render(); });
  $('examples-tree').addEventListener('click', (e) => {
    const b = e.target.closest('.examples-file');
    if (b) select(b.dataset.address);
  });
  $('examples-detail-body').replaceChildren(h('p', { class: 'media-summary' }, 'Pick a file to see it.'));

  return { show: refresh, hide() {} };
}
