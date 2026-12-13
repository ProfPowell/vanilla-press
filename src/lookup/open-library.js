import { getJson } from './http.js';

const SOURCE = 'Open Library';
const SITE_URL = 'https://openlibrary.org';
const SEARCH_FIELDS = 'key,title,author_name,first_publish_year,publisher,isbn,cover_i,number_of_pages_median';

const credit = (url) => ({ name: SOURCE, site: SOURCE, siteUrl: SITE_URL, url });
const yearOf = (s) => { const m = /\b(\d{4})\b/.exec(String(s ?? '')); return m ? Number(m[1]) : null; };
const line = (...parts) => parts.filter((p) => p !== null && p !== undefined && p !== '').join(' · ');

function binding(format) {
  const f = String(format ?? '').toLowerCase();
  if (f.includes('hardcover') || f.includes('hardback')) return 'Hardcover';
  if (f.includes('paperback')) return 'Paperback';
  return null;
}

/**
 * Look a book up by ISBN-13.
 * @param {string} isbn13
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<import('./http.js').Match[]>} 0 or 1 matches
 */
export async function bookByIsbn(isbn13, { fetch, timeoutMs } = {}) {
  const url = `${SITE_URL}/api/books?bibkeys=ISBN:${encodeURIComponent(isbn13)}&format=json&jscmd=data`;
  const data = await getJson(url, { fetch, timeoutMs, source: SOURCE });
  const rec = data && data[`ISBN:${isbn13}`];
  if (!rec || !rec.title) return [];
  const authors = (rec.authors ?? []).map((a) => a.name).filter(Boolean);
  const publisher = rec.publishers?.[0]?.name ?? null;
  const year = yearOf(rec.publish_date);
  const fields = {};
  if (authors.length) fields.Author = authors.join(', ');
  fields.ISBN = isbn13;
  if (publisher) fields.Publisher = publisher;
  if (year) fields.Year = year;
  if (Number.isFinite(rec.number_of_pages)) fields.Pages = rec.number_of_pages;
  const bind = binding(rec.physical_format);
  if (bind) fields.Binding = bind;
  const genres = (rec.subjects ?? []).map((s) => s.name).filter(Boolean).slice(0, 10);
  return [{
    source: 'openlibrary',
    id: rec.key || `ISBN:${isbn13}`,
    title: rec.title,
    line: line(authors.join(', '), year, publisher),
    coverUrl: rec.cover?.large ?? null,
    fields,
    lists: genres.length ? { Genre: genres } : {},
    credit: credit(rec.url ? new URL(rec.url, SITE_URL).href : `${SITE_URL}/isbn/${isbn13}`),
  }];
}

/**
 * Search books by title text.
 * @param {string} text
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<import('./http.js').Match[]>} at most 10 matches
 */
export async function searchBooks(text, { fetch, timeoutMs } = {}) {
  const url = `${SITE_URL}/search.json?q=${encodeURIComponent(text)}&fields=${SEARCH_FIELDS}&limit=10`;
  const data = await getJson(url, { fetch, timeoutMs, source: SOURCE });
  const docs = Array.isArray(data?.docs) ? data.docs : [];
  return docs.filter((d) => d && d.title).slice(0, 10).map((d) => {
    const author = (d.author_name ?? []).join(', ');
    const publisher = d.publisher?.[0] ?? null;
    const isbn = (d.isbn ?? []).find((i) => /^\d{13}$/.test(i));
    const fields = {};
    if (author) fields.Author = author;
    if (isbn) fields.ISBN = isbn;
    if (publisher) fields.Publisher = publisher;
    if (d.first_publish_year) fields.Year = d.first_publish_year;
    if (Number.isFinite(d.number_of_pages_median)) fields.Pages = d.number_of_pages_median;
    return {
      source: 'openlibrary',
      id: d.key || d.title,
      title: d.title,
      line: line(author, d.first_publish_year, publisher),
      coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null,
      fields,
      lists: {},
      credit: credit(d.key ? `${SITE_URL}${d.key}` : SITE_URL),
    };
  });
}
