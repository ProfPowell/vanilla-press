// Typed codes: ISBN-10, ISBN-13, and shop barcodes. Pure, no I/O.

// EAN-13, EAN-8 and UPC-A share one check: weights 3,1,3,1 from the digit
// next to the check digit, so the same sum works for all three lengths.
export function validEan(digits) {
  if (typeof digits !== 'string' || !/^\d+$/.test(digits)) return false;
  if (![8, 12, 13].includes(digits.length)) return false;
  let sum = 0;
  for (let i = digits.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(digits[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

function isbn10Valid(s) {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = s[i];
    const v = c === 'X' ? 10 : Number(c);
    if (c === 'X' && i !== 9) return false;
    sum += (10 - i) * v;
  }
  return sum % 11 === 0;
}

export function isbn10to13(s) {
  const t = String(s ?? '').replace(/[\s-]/g, '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(t) || !isbn10Valid(t)) return null;
  const body = '978' + t.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 ? 3 : 1);
  return body + String((10 - (sum % 10)) % 10);
}

const BAD_DIGIT = 'That code doesn\'t look right (the check digit is wrong). Check it and try again.';

export function classifyQuery(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { kind: 'bad', message: 'Type a title or a barcode number.' };
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  if (!/^(\d+|\d{9}X)$/.test(compact) || ![8, 10, 12, 13].includes(compact.length)) {
    return { kind: 'title', text: raw };
  }
  if (compact.length === 10) {
    const isbn13 = isbn10to13(compact);
    return isbn13 ? { kind: 'isbn', isbn13 } : { kind: 'bad', message: BAD_DIGIT };
  }
  if (!validEan(compact)) return { kind: 'bad', message: BAD_DIGIT };
  if (compact.length === 13 && /^97[89]/.test(compact)) return { kind: 'isbn', isbn13: compact };
  return { kind: 'upc', code: compact };
}
