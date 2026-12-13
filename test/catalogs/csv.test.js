import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv } from '../../src/catalogs/csv.js';

test('parseCsv: quotes, doubled quotes, commas and line breaks inside cells', () => {
  const text = 'Title,Notes\r\n"Buffalo, 1913","He said ""hi""\nthen left"\r\nPlain,\r\n';
  assert.deepEqual(parseCsv(text), [['Title', 'Notes'], ['Buffalo, 1913', 'He said "hi"\nthen left'], ['Plain', '']]);
});

test('parseCsv: a byte order mark, bare LF or CR line ends, and no final line end', () => {
  assert.deepEqual(parseCsv('﻿a,b\nc,d'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsv('a,b\rc,d\r'), [['a', 'b'], ['c', 'd']]);
});

test('parseCsv: blank lines are dropped; short rows are padded to the header', () => {
  assert.deepEqual(parseCsv('a,b,c\n\n1\n,,\n'), [['a', 'b', 'c'], ['1', '', '']]);
});

test('parseCsv: a tab-separated file (as Numbers or Excel may save) is read by its tabs', () => {
  assert.deepEqual(parseCsv('Title\tYear\nBuffalo, nickel\t1913\n'), [['Title', 'Year'], ['Buffalo, nickel', '1913']]);
});

test('parseCsv: an unclosed quote is an error naming its line', () => {
  assert.throws(() => parseCsv('a,b\n"open,1\n2,3'), /line 2/);
});

test('toCsv: quotes what needs it, CRLF line ends, a byte order mark first', () => {
  const out = toCsv([['Title', 'Notes'], ['Buffalo, 1913', 'say "hi"\nok'], ['5¢', '']]);
  assert.equal(out, '﻿Title,Notes\r\n"Buffalo, 1913","say ""hi""\nok"\r\n5¢,\r\n');
});

test('toCsv guards cells a spreadsheet would run as a formula, and parseCsv takes the guard off', () => {
  const rows = [['A'], ['=SUM(A1)'], ['+1 plus'], ['@who'], ['-5'], ['-x']];
  const out = toCsv(rows);
  assert.match(out, /'=SUM\(A1\)/);
  assert.match(out, /'\+1 plus/);
  assert.match(out, /'@who/);
  assert.match(out, /\r\n-5\r\n/, 'a negative number stays a number');
  assert.match(out, /'-x/);
  assert.deepEqual(parseCsv(out), rows);
});

test('round trip keeps every value', () => {
  const rows = [['id', 'Title', 'Categories'], ['item_1', 'Lincoln "Wheat", VDB', '1¢ > Lincoln; 5¢ > Buffalo'], ['item_2', 'line\r\nbreak', '']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows.map((r) => r.map((c) => c.replace(/\r\n/g, '\n'))));
});

test('decodeCsvBytes: UTF-8 as it is; otherwise Windows Latin-1, said so', async () => {
  const { decodeCsvBytes } = await import('../../src/catalogs/csv.js');
  const utf8 = new TextEncoder().encode('5¢ café');
  assert.deepEqual(decodeCsvBytes(utf8), { text: '5¢ café', encoding: 'utf-8' });
  const latin = Uint8Array.from([0x35, 0xa2, 0x20, 0x63, 0x61, 0x66, 0xe9]); // "5¢ café" as Excel's plain CSV writes it
  assert.deepEqual(decodeCsvBytes(latin), { text: '5¢ café', encoding: 'windows-1252' });
});

test('parseCsv: a semicolon-separated file (Excel in many European languages) is read by its semicolons', () => {
  assert.deepEqual(parseCsv('Title;Paid\nBuffalo, nickel;12,50\n'), [['Title', 'Paid'], ['Buffalo, nickel', '12,50']]);
});

test('parseCsv: each row knows the line it starts on, past blank lines and line breaks in cells', () => {
  const rows = parseCsv('a,b\n\n"x\ny",1\nz,2\n');
  assert.deepEqual(rows.map((r) => r.line), [1, 3, 5]);
});
