/**
 * The Phone screen: the phone capture switch, pairing codes (as a QR code to
 * scan) and the paired phones, each of which can be removed.
 * @module phone-page
 */

import { api, h } from './app-api.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const errorEl = $('error');
const enabled = $('phone-enabled');
let pairTimer = null;
let watching = 0; // the newest pairing watch; older ones stop

function announce(message) {
  statusEl.textContent = statusEl.textContent === message ? `${message} ` : message;
}
function showError(message) {
  errorEl.textContent = message || '';
  errorEl.hidden = !message;
}

const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

function render(state) {
  enabled.checked = state.enabled;
  $('phone-problem').textContent = state.error || '';
  $('phone-problem').hidden = !state.error;
  $('phone-where').hidden = !state.running;
  $('phone-addresses').replaceChildren(...state.addresses.map((url, i) => h('li', {},
    h('code', {}, url), i === 0 && state.addresses.length > 1 ? h('span', { class: 'muted' }, ' (or, if that doesn’t open, one below)') : null)));
  $('pair-panel').hidden = !state.running;
  if (!state.running) clearCode();
  $('devices').replaceChildren(...(state.devices.length
    ? state.devices.map((d) => h('li', { 'data-device': d.id },
      h('strong', {}, d.name), ' ',
      h('span', { class: 'muted' }, `paired ${when(d.paired)}, last used ${when(d.lastSeen)}`), ' ',
      removeButton(d)))
    : [h('li', { class: 'muted' }, 'No phones yet.')]));
}

function removeButton(device) {
  const b = h('button', { type: 'button', 'aria-label': `Remove ${device.name}` }, 'Remove');
  b.addEventListener('click', async () => {
    if (!confirm(`Remove “${device.name}”? It will need a new pairing code to add items again.`)) return;
    try {
      render(await api(`/api/phone/devices/${encodeURIComponent(device.id)}`, { method: 'DELETE' }));
      announce(`${device.name} removed.`);
    } catch (err) { showError(err.message); }
  });
  return b;
}

function clearCode() {
  clearTimeout(pairTimer);
  pairTimer = null;
  $('pair-code').replaceChildren();
  $('pair-code').hidden = true;
}

async function makeCode() {
  showError('');
  try {
    const { code, urls, expiresAt } = await api('/api/phone/pairing', { method: 'POST' });
    const url = urls[0];
    const box = $('pair-code');
    box.replaceChildren(
      url ? h('qr-code', { value: url, size: '220', 'error-correction': 'M' }, h('a', { href: url }, url)) : null,
      h('p', {}, 'Or open the address above on the phone and type this code: ', h('strong', { class: 'phone-code' }, code)),
      h('p', { class: 'muted' }, `Works once, until ${new Date(expiresAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}.`));
    box.hidden = false;
    announce('Pairing code ready. Scan it with the phone.');
    clearTimeout(pairTimer);
    pairTimer = setTimeout(() => { clearCode(); announce('The pairing code expired.'); }, Date.parse(expiresAt) - Date.now());
    watchForPairing();
  } catch (err) { showError(err.message); }
}

/** While a code is showing, notice the new phone and refresh the list. */
async function watchForPairing() {
  const mine = ++watching;
  const before = (await api('/api/phone')).devices.map((d) => d.id);
  const tick = async () => {
    if (!pairTimer || mine !== watching) return;
    try {
      const state = await api('/api/phone');
      const added = state.devices.find((d) => !before.includes(d.id));
      if (added) {
        clearCode();
        render(state);
        announce(`Paired ${added.name}.`);
        return;
      }
    } catch { /* keep trying while the code is showing */ }
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 2000);
}

enabled.addEventListener('change', async () => {
  showError('');
  enabled.disabled = true;
  try {
    const state = await api('/api/phone', { method: 'PUT', body: { enabled: enabled.checked } });
    render(state);
    announce(state.running ? 'Phone capture is on.' : state.enabled ? 'Phone capture could not start.' : 'Phone capture is off.');
  } catch (err) {
    showError(err.message);
    enabled.checked = !enabled.checked;
  } finally {
    enabled.disabled = false;
  }
});
$('pair-btn').addEventListener('click', makeCode);

api('/api/phone').then(render, (err) => showError(err.message));
