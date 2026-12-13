/**
 * Reading and writing CSV for collection import and export. Pure and browser-safe.
 * Writes UTF-8 with a byte order mark and CRLF line ends, so Excel shows "5¢" as it is.
 * A cell a spreadsheet would run as a formula (=, +, -, @ first, not a number) is written
 * with a leading apostrophe, which reading takes off again.
 * @module catalogs/csv
 */

const FORMULA = /^[=+\-@]/;
const NUMBER = /^-?\d+(\.\d+)?$/;
const GUARDED = /^'[=+\-@]/;

/**
 * @param {string} text
 * @returns {string[][]} rows of cells; blank lines dropped, short rows padded to the first row
 * @throws {Error} on a quote left open, naming its line
 */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const firstLine = s.slice(0, s.search(/[\r\n]|$/));
  // The header's most common of tab, semicolon (Excel in many European languages) and comma.
  const count = (ch) => firstLine.split(ch).length - 1;
  const sep = ['\t', ';'].find((ch) => count(ch) > count(',') && count(ch) >= count(ch === '\t' ? ';' : '\t')) ?? ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let quoteLine = 1;
  let rowLine = 1;
  let i = 0;
  const endCell = () => { row.push(GUARDED.test(cell) ? cell.slice(1) : cell); cell = ''; };
  const endRow = () => {
    endCell();
    // Where the row starts in the file, for messages; not enumerable, so rows compare as plain arrays.
    Object.defineProperty(row, 'line', { value: rowLine, enumerable: false });
    rows.push(row);
    row = [];
  };
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      if (c === '\r' && s[i + 1] === '\n') { cell += '\n'; line++; i += 2; continue; }
      if (c === '\n' || c === '\r') { cell += '\n'; line++; i++; continue; }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '') { quoted = true; quoteLine = line; i++; continue; }
    if (c === sep) { endCell(); i++; continue; }
    if (c === '\r' || c === '\n') {
      endRow(); line++;
      rowLine = line;
      i += c === '\r' && s[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    cell += c; i++;
  }
  if (quoted) throw new Error(`A quote opened on line ${quoteLine} is never closed.`);
  if (cell !== '' || row.length) endRow();
  const kept = rows.filter((r) => r.some((v) => v.trim() !== ''));
  const width = kept[0]?.length ?? 0;
  return kept.map((r) => {
    if (r.length >= width) return r;
    const padded = [...r, ...Array(width - r.length).fill('')];
    Object.defineProperty(padded, 'line', { value: r.line, enumerable: false });
    return padded;
  });
}

/**
 * A file's bytes as text: UTF-8 when they are valid UTF-8, else Windows Latin-1 (what
 * Excel's plain "CSV" writes), so "5¢" and accents survive either way.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {{ text: string, encoding: 'utf-8'|'windows-1252' }}
 */
export function decodeCsvBytes(bytes) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

function cellText(value) {
  const v = value == null ? '' : String(value);
  const safe = FORMULA.test(v) && !NUMBER.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * @param {Array<Array<unknown>>} rows
 * @returns {string}
 */
export function toCsv(rows) {
  return `﻿${rows.map((r) => r.map(cellText).join(',')).join('\r\n')}\r\n`;
}
