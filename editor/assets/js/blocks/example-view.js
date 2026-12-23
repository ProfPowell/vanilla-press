/**
 * Draws an `exampleDisplay` model as read-only DOM under a block. Text is only
 * ever set with textContent: a file holding `</code-block>` or `<script>` stays text.
 *
 * @module editor/blocks/example-view
 */


function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const codeBox = (text) => el('pre', 'pm-example-code', text);

/**
 * @param {ReturnType<import('./example-display.js').exampleDisplay>} model
 * @param {{ openHref?: string|null }} [opts]  the preview URL of a browser window's page
 * @returns {HTMLElement|null}
 */
export function renderExample(model, { openHref = null } = {}) {
  if (!model) return null;
  const box = el('div', 'pm-example');
  box.dataset.kind = model.kind;
  const head = (address) => box.append(el('p', 'pm-example-address', address));
  const fail = (msg) => box.append(el('p', 'pm-example-error', msg));

  if (model.kind === 'playground') {
    for (const part of model.parts) {
      const section = el('div', 'pm-example-part');
      section.append(el('p', 'pm-example-address', part.address));
      section.append(part.error ? el('p', 'pm-example-error', part.error) : codeBox(part.text));
      box.append(section);
    }
    return box;
  }
  head(model.address);
  if (model.error && !model.lines) { fail(model.error); return box; }
  if (model.error) fail(model.error);
  if (model.kind === 'listing' && model.lines) {
    const pre = el('pre', 'pm-example-code');
    for (const line of model.lines) {
      const row = el('span', 'pm-example-line');
      if (line.marked) row.dataset.marked = '';
      row.append(el('span', 'pm-example-n', String(line.n)), el('span', 'pm-example-text', line.text));
      pre.append(row, '\n');
    }
    box.append(pre);
  } else if (model.kind === 'browser') {
    if (model.note) box.append(el('p', 'pm-example-note', model.note));
    if (model.open && openHref) {
      const a = el('a', 'pm-example-open', 'Open');
      a.href = openHref;
      a.target = '_blank';
      a.rel = 'noopener';
      box.append(a);
    }
    if (model.text != null) box.append(codeBox(model.text));
  } else if (model.text != null) {
    box.append(codeBox(model.text));
  }
  return box;
}
