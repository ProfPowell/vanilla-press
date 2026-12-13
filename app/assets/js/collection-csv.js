/**
 * A collection's CSV screens, shown in place of its items list: Export (choose the
 * columns, download the file) and Import (choose a file, check what each column is, see
 * what will happen, then import). Renders and wires events; the server plans and applies.
 * @module collection-csv
 */
import { api, h } from './app-api.js';
import { csvColumns } from '../../../src/catalogs/csv-items.js';
import { decodeCsvBytes } from '../../../src/catalogs/csv.js';

const LEVEL = { public: '', friends: ' (friends)', private: ' (private)' };
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const backButton = (onClose) => {
  const b = h('button', { type: 'button', 'data-role': 'back', class: 'btn-quiet' }, '← Back to items');
  b.addEventListener('click', onClose);
  return b;
};

/**
 * Export: a checkbox per column (all ticked), and a link that downloads those columns.
 * @param {{ siteId: string, catalog: Object, agencies: Object, onClose: () => void }} opts
 * @returns {HTMLElement}
 */
export function createExportView({ siteId, catalog, agencies, onClose }) {
  const base = `/api/sites/${encodeURIComponent(siteId)}/catalogs/${encodeURIComponent(catalog.id)}/export.csv`;
  const columns = csvColumns(catalog.design, agencies);
  const boxes = columns.map((c) => {
    const id = `export-col-${c.key.replace(/[^a-z0-9_-]/gi, '-')}`;
    const box = h('input', { type: 'checkbox', id, value: c.key, checked: true });
    box.checked = true;
    return { box, li: h('li', {}, box, ' ', h('label', { for: id }, `${c.header}${LEVEL[c.level] ?? ''}`)) };
  });
  const link = h('a', { id: 'export-download', class: 'btn primary', download: '' }, 'Download CSV');
  const note = h('p', { class: 'detail-hint', id: 'export-note', role: 'status' });
  const sync = () => {
    const keys = boxes.filter((b) => b.box.checked).map((b) => b.box.value);
    link.setAttribute('href', `${base}?columns=${encodeURIComponent(keys.join(','))}`);
    link.toggleAttribute('aria-disabled', keys.length === 0);
    note.textContent = keys.length ? '' : 'Choose at least one column.';
  };
  link.addEventListener('click', (e) => { if (link.hasAttribute('aria-disabled')) e.preventDefault(); });
  for (const b of boxes) b.box.addEventListener('change', sync);
  const all = h('button', { type: 'button', id: 'export-all' }, 'All');
  all.addEventListener('click', () => { for (const b of boxes) b.box.checked = true; sync(); });
  const none = h('button', { type: 'button', id: 'export-none' }, 'None');
  none.addEventListener('click', () => { for (const b of boxes) b.box.checked = false; sync(); });
  sync();
  return h('div', { class: 'csv-view', id: 'collection-export' },
    backButton(onClose),
    h('h2', {}, 'Export to a CSV file'),
    h('p', { class: 'detail-hint' }, 'Every item, with the columns you choose. Private columns are yours: keep the file somewhere safe. The ID column lets you import the file back to update the same items.'),
    h('fieldset', { class: 'csv-columns' },
      h('legend', {}, 'Columns'),
      h('div', { class: 'design-add' }, all, none),
      h('ul', { class: 'csv-column-list' }, ...boxes.map((b) => b.li))),
    h('div', { class: 'design-add' }, link),
    note);
}

/**
 * Import: choose a file; the server says what each column looks like and what each row
 * would do; Import applies it. `onClose(changed)` returns to the list.
 * @param {{ siteId: string, catalog: Object, confirm: (q: Object) => Promise<boolean>,
 *   onClose: (changed: boolean) => void }} opts
 * @returns {HTMLElement}
 */
export function createImportView({ siteId, catalog, confirm, onClose }) {
  const base = `/api/sites/${encodeURIComponent(siteId)}/catalogs/${encodeURIComponent(catalog.id)}`;
  let csv = null;
  let mapping = null;
  let preview = null; // the shown preview, with `request`: exactly what Import sends
  let latest = 0;
  let busy = false;
  let changed = false;

  const file = h('input', { type: 'file', id: 'import-file', accept: '.csv,text/csv,.tsv,.txt,text/tab-separated-values' });
  const error = h('p', { class: 'error', role: 'alert', id: 'import-error', hidden: true });
  // An empty status line still draws the app's status dot: it says something or it hides.
  const statusLine = h('p', { class: 'status', role: 'status', id: 'import-status', hidden: true });
  const setStatus = (text) => { statusLine.textContent = text; statusLine.hidden = !text; };
  const columnsPart = h('div', { id: 'import-columns' });
  const planPart = h('div', { id: 'import-plan' });
  const createChoices = h('input', { type: 'checkbox', id: 'import-new-choices', checked: true });
  createChoices.checked = true;
  const go = h('button', { type: 'button', class: 'primary', id: 'import-go', disabled: true }, 'Import');
  const cancel = h('button', { type: 'button', id: 'import-cancel' }, 'Cancel');
  const actions = h('div', { class: 'design-add', hidden: true }, go, cancel);
  const after = h('div', { id: 'import-done' });
  const encodingNote = h('p', { class: 'detail-hint', id: 'import-encoding', hidden: true });
  /** While an import runs nothing that would change what it imports can be touched. */
  const lockInputs = (on) => {
    file.disabled = on;
    createChoices.disabled = on;
    for (const select of columnsPart.querySelectorAll('select')) select.disabled = on;
  };
  const clearPreview = () => {
    preview = null;
    columnsPart.replaceChildren();
    planPart.replaceChildren();
    actions.hidden = true;
  };
  const setError = (m) => { error.textContent = m || ''; error.hidden = !m; };

  async function refresh() {
    if (busy || csv == null) return;
    const mine = ++latest;
    const request = { csv, mapping, createChoices: createChoices.checked };
    go.disabled = true; // until this preview is shown, Import would apply something not seen
    setError('');
    setStatus('Reading the file…');
    try {
      const data = await api(`${base}/import/preview`, { method: 'POST', body: request });
      if (mine !== latest) return;
      preview = { ...data, request: { ...request, mapping: data.mapping } };
      mapping = data.mapping;
      setStatus('');
      drawColumns();
      drawPlan();
    } catch (err) {
      if (mine !== latest) return;
      setStatus('');
      clearPreview();
      setError(err.message);
    }
  }

  function drawColumns() {
    const { headers, samples, columns } = preview;
    const rows = headers.map((header, i) => {
      const id = `import-map-${i}`;
      const select = h('select', { id, 'data-column': String(i) },
        h('option', { value: '', selected: mapping[i] == null }, 'Don’t import'),
        ...columns.map((c) => h('option', { value: c.key, selected: mapping[i] === c.key }, `${c.header}${LEVEL[c.level] ?? ''}`)));
      select.addEventListener('change', () => {
        if (busy) return;
        mapping = mapping.map((k, j) => (j === i ? select.value || null : k));
        refresh();
      });
      return h('tr', {},
        h('th', { scope: 'row' }, h('label', { for: id }, header || `Column ${i + 1}`)),
        h('td', { class: 'csv-sample' }, samples[i].filter(Boolean).join(' · ') || '(empty)'),
        h('td', {}, select));
    });
    columnsPart.replaceChildren(
      h('h3', {}, 'Columns'),
      h('table', { class: 'design-fields csv-map' },
        h('thead', {}, h('tr', {}, ...['In the file', 'First values', 'Imports as'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, ...rows)));
  }

  const rowName = (r) => `Row ${r.row}${r.title ? `, “${r.title}”` : ''}`;

  function drawPlan() {
    const { plan } = preview;
    const out = [h('h3', {}, 'What will happen')];
    if (plan.notes?.length) out.push(h('ul', { class: 'detail-hint', id: 'import-notes' }, ...plan.notes.map((n) => h('li', {}, n))));
    if (plan.problems.length) {
      out.push(h('ul', { class: 'error', id: 'import-problems' }, ...plan.problems.map((p) => h('li', {}, p))));
    } else {
      const { create, update, same, error: bad } = plan.counts;
      const published = plan.rows.filter((r) => r.action === 'update' && r.published).length;
      out.push(h('p', { id: 'import-summary' }, [
        create && `${plural(create, 'new item')} (as ${create === 1 ? 'a draft' : 'drafts'})`,
        update && `${plural(update, 'item')} updated${published ? `, ${published} of them published` : ''}`,
        same && `${plural(same, 'item')} unchanged`,
        bad && `${plural(bad, 'row')} with problems, skipped`,
      ].filter(Boolean).join('; ') + '.'));
      if (published) {
        out.push(h('p', { class: 'detail-hint' }, 'Published items show the changes on the site once they are published again. You can do that after the import.'));
      }
      if (plan.newChoices.length || !createChoices.checked) {
        out.push(h('fieldset', { class: 'csv-new-choices' },
          h('legend', {}, 'New categories'),
          h('p', {}, createChoices, ' ', h('label', { for: 'import-new-choices' }, plan.newChoices.length
            ? `Add ${plural(plan.newChoices.length, 'new category', 'new categories')} the file uses`
            : 'Add the categories the file uses that this collection doesn’t have')),
          plan.newChoices.length ? h('ul', {}, ...plan.newChoices.map((c) => h('li', {}, `${c.listLabel}: ${c.path.join(' > ')}`))) : null));
      }
      const listOf = (id, title, rows, text) => (rows.length
        ? h('details', { id, open: id === 'import-errors' },
          h('summary', {}, `${title} (${rows.length})`),
          h('ul', {}, ...rows.map((r) => h('li', {}, `${rowName(r)}: ${text(r)}`))))
        : null);
      out.push(
        listOf('import-errors', 'Rows with problems', plan.rows.filter((r) => r.action === 'error'), (r) => r.errors.join(' ')),
        listOf('import-warnings', 'Notes', plan.rows.filter((r) => r.action !== 'error' && r.warnings.length), (r) => r.warnings.join(' ')),
        listOf('import-updates', 'Changes', plan.rows.filter((r) => r.action === 'update'), (r) => r.changes.join(', ')),
        listOf('import-new', 'New items', plan.rows.filter((r) => r.action === 'create'), () => 'new draft'));
    }
    planPart.replaceChildren(...out.filter(Boolean));
    const todo = plan.problems.length ? 0 : plan.counts.create + plan.counts.update;
    go.textContent = todo ? `Import ${plural(todo, 'item')}` : 'Nothing to import';
    go.disabled = !todo || busy;
    actions.hidden = false;
  }

  async function publishChanged(ids, button) {
    const post = (extra) => api(`${base}/publish-drafts`, { method: 'POST', body: { itemIds: ids, ...extra } });
    button.disabled = true;
    setError('');
    const note = after.querySelector('#import-publish-status');
    note.hidden = false;
    note.textContent = 'Publishing…';
    try {
      let result;
      try {
        result = await post({});
      } catch (err) {
        const warnings = err.status === 409 ? err.data?.photoWarnings : null;
        if (!warnings?.length) throw err;
        note.textContent = '';
        const raise = await confirm({
          title: 'Make these photos less visible?',
          description: 'These photos are less restricted than the item that uses them, so they would show on a site the item does not. Raising them also hides them in the posts that use them.',
          items: warnings.map((w) => `${w.file}: ${w.access} becomes ${w.needed}, for “${w.item?.title || 'an item'}”`),
          ok: 'Raise and publish', busyText: 'Publishing…',
        });
        if (!raise) { button.disabled = false; return; }
        note.textContent = 'Publishing…';
        result = await post({ confirmRaisePhotoAccess: true });
      }
      note.textContent = result.status === 'saved' ? 'Saved, not pushed. The site updates the next time it is pushed.' : 'Published.';
    } catch (err) {
      note.textContent = '';
      button.disabled = false;
      setError(err.message);
    }
  }

  async function doImport() {
    if (busy || !preview || go.disabled) return;
    busy = true;
    latest++; // a preview still on its way is stale now
    go.disabled = true;
    lockInputs(true);
    setError('');
    setStatus('Importing…');
    try {
      const done = await api(`${base}/import`, { method: 'POST', body: preview.request });
      changed = true;
      setStatus('');
      clearPreview();
      csv = null; // a second Import needs a file chosen again
      lockInputs(false);
      const parts = [
        done.created && `${plural(done.created, 'new draft')}`,
        done.updated && `${plural(done.updated, 'item')} updated`,
        done.choicesAdded && `${plural(done.choicesAdded, 'new category', 'new categories')}`,
        done.skipped && `${plural(done.skipped, 'row')} skipped`,
      ].filter(Boolean);
      const back = h('button', { type: 'button', class: 'primary', id: 'import-back' }, 'Back to items');
      back.addEventListener('click', () => onClose(true));
      const extra = [];
      if (done.publishedUpdated?.length) {
        const n = done.publishedUpdated.length;
        const publish = h('button', { type: 'button', id: 'import-publish' }, `Publish ${plural(n, 'changed item')}`);
        publish.addEventListener('click', () => publishChanged(done.publishedUpdated, publish));
        extra.push(h('p', {}, `${plural(n, 'published item')} changed. The site shows the changes once ${n === 1 ? 'it is' : 'they are'} published again.`),
          h('div', { class: 'design-add' }, publish), h('p', { class: 'status', role: 'status', id: 'import-publish-status', hidden: true }));
      }
      after.replaceChildren(h('p', { id: 'import-result' }, `Imported: ${parts.join(', ') || 'nothing changed'}.`), ...extra, h('div', { class: 'design-add' }, back));
      back.focus();
    } catch (err) {
      setStatus('');
      setError(err.data?.problems?.join(' ') || err.message);
      go.disabled = false;
      lockInputs(false);
    } finally {
      busy = false;
    }
  }

  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    csv = null;
    mapping = null;
    latest++;
    clearPreview();
    encodingNote.hidden = true;
    if (chosen.size > MAX_FILE_BYTES) { setError('This file is too big to import (10 MB at most).'); return; }
    // Excel's plain "CSV" is not UTF-8: read it as Windows Latin-1 rather than lose ¢ and accents.
    const { text, encoding } = decodeCsvBytes(new Uint8Array(await chosen.arrayBuffer()));
    csv = text;
    if (encoding !== 'utf-8') {
      encodingNote.textContent = 'This file isn\u2019t saved as UTF-8, so it was read as Windows Latin-1. Check that ¢ and accents look right in the first values below; if not, save it as \u201cCSV UTF-8\u201d and choose it again.';
      encodingNote.hidden = false;
    }
    after.replaceChildren();
    await refresh();
  });
  createChoices.addEventListener('change', refresh);
  go.addEventListener('click', doImport);
  cancel.addEventListener('click', () => onClose(changed));

  return h('div', { class: 'csv-view', id: 'collection-import' },
    backButton(() => onClose(changed)),
    h('h2', {}, 'Import from a CSV file'),
    h('p', { class: 'detail-hint' }, 'A row with an ID (as an export writes) updates that item; a row without one becomes a new draft. Only the columns in the file change, and an empty cell clears its value. Categories are paths like “5¢ > Buffalo”, several separated by “;”. Add photos afterwards.'),
    h('p', {}, h('label', { for: 'import-file' }, 'CSV file '), file),
    encodingNote, error, statusLine, columnsPart, planPart, actions, after);
}
