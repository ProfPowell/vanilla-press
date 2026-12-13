/**
 * One collection's items: a table (thumbnail, title, status, level, updated) with a text
 * filter and New item, and the item editor in its place when one is opened. Renders and wires
 * events only; the rules live on the server.
 * @module collection-items
 */
import { api, h, formatDate } from './app-api.js';
import { effectiveLevel } from '../../../src/catalogs/model.js';
import { lookupKind } from '../../../src/catalogs/lookup-fill.js';
import { createItemEditor } from './collection-item-editor.js';
import { createExportView, createImportView } from './collection-csv.js';

const levelName = (level) => ({ public: 'Public', friends: 'Friends' }[level] || 'Private');

/**
 * @param {{ siteId: string, container: HTMLElement, catalog: Object, agencies: Object,
 *   confirm: (q: Object) => Promise<boolean>,
 *   onCounts?: (counts: {itemCount: number, publishedCount: number, everPublished: boolean}) => void,
 *   upload?: Function, downscale?: Function }} opts
 * @returns {{ show: () => Promise<void>, isDirty: () => boolean, setCatalog: (catalog: Object) => void }}
 */
export function createItemsView({ siteId, container, catalog: given, agencies, confirm, onCounts, upload, downscale }) {
  let catalog = given;
  const base = `/api/sites/${encodeURIComponent(siteId)}/catalogs/${encodeURIComponent(given.id)}/items`;
  let items = [];
  let tags = [];
  let editor = null; // the open item editor, when there is one
  let latest = 0;
  let publishing = false;
  const parts = {};

  const reportCounts = () => onCounts?.({
    itemCount: items.length,
    publishedCount: items.filter((i) => i.status === 'published').length,
    everPublished: items.some((i) => !!i.published), // an unpublished item keeps its published date
  });
  const setError = (message) => { parts.error.textContent = message || ''; parts.error.hidden = !message; };

  function row(item) {
    const main = (item.photos || []).find((p) => p.main) || item.photos?.[0];
    const open = h('button', { type: 'button', 'data-role': 'open', class: 'item-open' }, item.title || 'Untitled');
    open.addEventListener('click', () => openEditor(item.id));
    return h('tr', { 'data-item-id': item.id, 'data-title': (item.title || '').toLowerCase() },
      h('td', {}, main ? h('img', { class: 'item-thumb', src: `/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(main.file)}`, alt: '', loading: 'lazy', width: '48', height: '48' }) : null),
      h('td', {}, open),
      h('td', {}, item.status === 'published' ? 'Published' : 'Draft'),
      h('td', {}, levelName(effectiveLevel(catalog, item))),
      h('td', {}, formatDate(item.updated)));
  }

  function applyFilter() {
    const needle = parts.filter.value.trim().toLowerCase();
    let shown = 0;
    for (const tr of parts.body.children) {
      const match = !needle || tr.getAttribute('data-title').includes(needle);
      tr.toggleAttribute('hidden', !match);
      if (match) shown++;
    }
    parts.empty.hidden = shown > 0;
    parts.empty.textContent = items.length ? 'No items match.' : 'No items yet. Add one with its title.';
  }

  const drafts = () => items.filter((i) => i.status !== 'published');

  function drawPublishAll() {
    const n = drafts().length;
    parts.publishAll.hidden = n === 0;
    parts.publishAll.textContent = `Publish all drafts (${n})`;
  }

  /** Publish every draft in one commit, build check and push, after asking (and after asking about photos). */
  async function publishAll() {
    if (publishing) return;
    const list = drafts();
    if (!list.length) return;
    const ids = list.map((i) => i.id);
    const post = (extra) => api(`${base.replace(/\/items$/, '')}/publish-drafts`, { method: 'POST', body: { itemIds: ids, ...extra } });
    setError('');
    const sure = await confirm({
      title: `Publish these ${list.length} ${list.length === 1 ? 'item' : 'items'}?`,
      description: 'They go on the site together, in one update.',
      items: list.map((i) => i.title || 'Untitled'),
      ok: 'Publish', busyText: 'Publishing…',
    });
    if (!sure) return;
    publishing = true;
    parts.publishAll.disabled = true;
    parts.publishAll.textContent = 'Publishing…';
    parts.publishStatus.textContent = 'Publishing…';
    try {
      let result;
      try {
        result = await post({});
      } catch (err) {
        const warnings = err.status === 409 ? err.data?.photoWarnings : null;
        if (!warnings?.length) throw err;
        parts.publishStatus.textContent = '';
        const raise = await confirm({
          title: 'Make these photos less visible?',
          description: 'These photos are less restricted than the item that uses them, so they would show on a site the item does not. Raising them also hides them in the posts that use them.',
          items: warnings.map((w) => `${w.file}: ${w.access} becomes ${w.needed}, for “${w.item?.title || 'an item'}”${w.posts?.length ? `; also used in posts: ${w.posts.join(', ')}` : ''}`),
          ok: 'Raise and publish', busyText: 'Publishing…',
        });
        if (!raise) return;
        parts.publishStatus.textContent = 'Publishing…';
        result = await post({ confirmRaisePhotoAccess: true });
      }
      const done = `Published ${list.length} ${list.length === 1 ? 'item' : 'items'}.`;
      parts.publishStatus.textContent = result.status === 'saved'
        ? 'Saved, not pushed. The site updates the next time it is pushed.'
        : `${done}${result.url ? ` ${result.url}` : ''}`;
      await load();
    } catch (err) {
      parts.publishStatus.textContent = '';
      setError(err.message);
    } finally {
      publishing = false;
      parts.publishAll.disabled = false;
      drawPublishAll();
    }
  }

  function drawList() {
    drawPublishAll();
    const sorted = [...items].sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
    parts.body.replaceChildren(...sorted.map(row));
    applyFilter();
  }

  async function load() {
    const mine = ++latest;
    try {
      const data = await api(base);
      if (mine !== latest) return;
      items = data.items;
      tags = data.tags || [];
      setError('');
    } catch (err) {
      if (mine === latest) setError(err.message);
      return;
    }
    reportCounts();
    drawList();
  }

  async function openEditor(itemId) {
    setError('');
    let item;
    try { item = await api(`${base}/${encodeURIComponent(itemId)}`); } catch (err) { setError(err.message); return; }
    const holder = h('div', { class: 'item-editor' });
    editor = createItemEditor({
      siteId, container: holder, catalog, item, tags, agencies, confirm, upload, downscale,
      onSaved(saved) {
        items = items.some((i) => i.id === saved.id) ? items.map((i) => (i.id === saved.id ? saved : i)) : [...items, saved];
        reportCounts();
      },
      async onDeleted(gone) {
        items = items.filter((i) => i.id !== gone.id);
        reportCounts();
        editor = null;
        container.replaceChildren(parts.list);
        drawList();
        await load();
        parts.newButton.focus?.();
      },
    });
    editor.backButton.addEventListener('click', closeEditor);
    container.replaceChildren(holder);
    holder.querySelector('#item-title')?.focus?.();
  }

  async function closeEditor() {
    if (editor?.isDirty()) {
      const discard = await confirm({
        title: 'Discard unsaved changes?', description: 'This item has changes that are not saved. Leaving it throws them away.',
        ok: 'Discard changes', busyText: 'Leaving…',
      });
      if (!discard) return;
    }
    editor = null;
    container.replaceChildren(parts.list);
    await load();
    parts.newButton.focus?.();
  }

  /** Export or Import in place of the list; back to the list (fresh when the import changed anything). */
  function openCsv(kind) {
    if (editor) return;
    setError('');
    const back = async (changedItems) => {
      container.replaceChildren(parts.list);
      if (changedItems) await load();
      (kind === 'export' ? parts.exportButton : parts.importButton).focus?.();
    };
    const view = kind === 'export'
      ? createExportView({ siteId, catalog, agencies, onClose: () => back(false) })
      : createImportView({ siteId, catalog, confirm, onClose: back });
    container.replaceChildren(view);
    view.querySelector(kind === 'export' ? '#export-download' : '#import-file')?.focus?.();
  }

  async function createItem() {
    const title = parts.newTitle.value.trim();
    // A collection with a lookup may start untitled: the lookup gives it a title and an address.
    if (!title && !lookupKind(catalog)) { setError('Give the item a title.'); parts.newTitle.focus?.(); return; }
    setError('');
    try {
      const created = await api(base, { method: 'POST', body: { title } });
      parts.newTitle.value = '';
      items = [...items, created];
      reportCounts();
      await openEditor(created.id);
    } catch (err) {
      setError(err.data?.errors?.join(' ') || err.message);
    }
  }

  // --- Build ---
  parts.error = h('p', { id: 'items-error', class: 'error', role: 'alert', hidden: true });
  const newPlaceholder = () => (lookupKind(catalog) ? 'Title of the new item (or leave empty and look it up)' : 'Title of the new item');
  parts.newTitle = h('input', { type: 'text', id: 'items-new-title', maxlength: '160', placeholder: newPlaceholder(), 'aria-label': 'Title of the new item', autocomplete: 'off' });
  parts.newTitle.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); createItem(); } });
  parts.newButton = h('button', { type: 'button', id: 'items-new', class: 'primary' }, 'New item');
  parts.newButton.addEventListener('click', createItem);
  parts.filter = h('input', { type: 'search', id: 'items-filter', placeholder: 'Filter by title', 'aria-label': 'Filter items by title', autocomplete: 'off' });
  parts.filter.addEventListener('input', applyFilter);
  parts.publishAll = h('button', { type: 'button', id: 'items-publish-drafts', hidden: true }, 'Publish all drafts (0)');
  parts.publishAll.addEventListener('click', publishAll);
  parts.publishStatus = h('p', { id: 'items-publish-status', class: 'status', role: 'status' });
  parts.exportButton = h('button', { type: 'button', id: 'items-export' }, 'Export CSV');
  parts.exportButton.addEventListener('click', () => openCsv('export'));
  parts.importButton = h('button', { type: 'button', id: 'items-import' }, 'Import CSV');
  parts.importButton.addEventListener('click', () => openCsv('import'));
  parts.body = h('tbody', {});
  parts.empty = h('p', { class: 'empty', hidden: true });
  parts.list = h('div', { class: 'items-list' },
    parts.error,
    h('div', { class: 'design-add' }, parts.newTitle, parts.newButton, parts.filter, parts.publishAll, parts.exportButton, parts.importButton),
    parts.publishStatus,
    h('table', { class: 'design-fields items-table' },
      h('thead', {}, h('tr', {}, ...['Photo', 'Title', 'Status', 'Who can see it', 'Updated'].map((t) => h('th', { scope: 'col' }, t)))),
      parts.body),
    parts.empty);
  container.replaceChildren(parts.list);

  return {
    /** Draw the list (fresh from the server), unless an item is open: that stays as it is. */
    async show() { if (!editor) await load(); },
    isDirty: () => !!editor?.isDirty(),
    /** The collection changed: new items and an open editor use it (an open editor keeps its edits). */
    setCatalog(next) {
      catalog = next;
      parts.newTitle.setAttribute('placeholder', newPlaceholder());
      editor?.setCatalog(next);
      if (!editor) drawList();
    },
  };
}
