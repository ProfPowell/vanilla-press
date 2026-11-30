import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages');

// True for the app's own origin and for the shell's own pages (file: URLs
// inside desktop/pages/). Everything else opens in the default browser.
export function isAppUrl(url, appOrigin, { pagesDir = PAGES } = {}) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'file:') {
    let p;
    try { p = resolve(fileURLToPath(u)); } catch { return false; }
    return p.startsWith(join(pagesDir, sep));
  }
  if (!appOrigin) return false;
  try { return u.origin === new URL(appOrigin).origin; } catch { return false; }
}
