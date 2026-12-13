import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bookByIsbn, searchBooks } from '../../src/lookup/open-library.js';
import { getJson, LookupError } from '../../src/lookup/http.js';

const fx = (n) => readFileSync(new URL(`../fixtures/lookup/${n}`, import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

function fakeFetch(body, { status = 200, calls = [] } = {}) {
  const f = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  f.calls = calls;
  return f;
}
const one = (rec) => ({ 'ISBN:9780261103344': rec });

test('bookByIsbn maps the recorded answer', async () => {
  const f = fakeFetch(fx('ol-books-isbn.json'));
  const [m, ...rest] = await bookByIsbn('9780261103344', { fetch: f });
  assert.equal(rest.length, 0);
  assert.equal(f.calls[0].url, 'https://openlibrary.org/api/books?bibkeys=ISBN:9780261103344&format=json&jscmd=data');
  assert.equal(f.calls[0].init.headers['User-Agent'], `VanillaPress/${pkg.version}`);
  assert.equal(m.source, 'openlibrary');
  assert.ok(m.id);
  assert.ok(m.title);
  assert.equal(m.fields.ISBN, '9780261103344');
  assert.equal(typeof m.fields.Author, 'string');
  assert.equal(m.fields.Publisher, 'HarperCollins Publishers');
  assert.equal(m.fields.Year, 2011);
  assert.ok(m.lists.Genre.length > 0 && m.lists.Genre.length <= 10);
  assert.match(m.coverUrl, /^https:\/\/covers\.openlibrary\.org\//);
  assert.equal(m.credit.site, 'Open Library');
  assert.ok(m.line.includes('2011'));
});

test('bookByIsbn maps pages, year text, authors and binding', async () => {
  const rec = { title: 'T', authors: [{ name: 'A' }, { name: 'B' }], publishers: [{ name: 'P' }, { name: 'Q' }],
    publish_date: 'Sept. 1991', number_of_pages: 310, physical_format: 'Mass Market Paperback' };
  const [m] = await bookByIsbn('9780261103344', { fetch: fakeFetch(one(rec)) });
  assert.equal(m.fields.Author, 'A, B');
  assert.equal(m.fields.Publisher, 'P');
  assert.equal(m.fields.Year, 1991);
  assert.equal(m.fields.Pages, 310);
  assert.equal(m.fields.Binding, 'Paperback');
  assert.equal(m.coverUrl, null);
  const [h] = await bookByIsbn('9780261103344', { fetch: fakeFetch(one({ ...rec, physical_format: 'Hardcover' })) });
  assert.equal(h.fields.Binding, 'Hardcover');
  const [n] = await bookByIsbn('9780261103344', { fetch: fakeFetch(one({ title: 'T' })) });
  assert.equal('Binding' in n.fields, false);
});

test('bookByIsbn caps genres at 10', async () => {
  const rec = { title: 'T', subjects: Array.from({ length: 15 }, (_, i) => ({ name: `s${i}` })) };
  const [m] = await bookByIsbn('9780261103344', { fetch: fakeFetch(one(rec)) });
  assert.equal(m.lists.Genre.length, 10);
});

test('an empty answer or a 404 gives no matches', async () => {
  assert.deepEqual(await bookByIsbn('9780261103344', { fetch: fakeFetch(fx('ol-books-empty.json')) }), []);
  assert.deepEqual(await bookByIsbn('9780261103344', { fetch: fakeFetch('', { status: 404 }) }), []);
});

test('searchBooks maps the recorded search', async () => {
  const f = fakeFetch(fx('ol-search-hobbit.json'));
  const ms = await searchBooks('The Hobbit Tolkien', { fetch: f });
  const u = new URL(f.calls[0].url);
  assert.equal(u.origin + u.pathname, 'https://openlibrary.org/search.json');
  assert.equal(u.searchParams.get('q'), 'The Hobbit Tolkien');
  assert.equal(u.searchParams.get('fields'), 'key,title,author_name,first_publish_year,publisher,isbn,cover_i,number_of_pages_median');
  assert.equal(u.searchParams.get('limit'), '10');
  assert.equal(f.calls[0].init.headers['User-Agent'], `VanillaPress/${pkg.version}`);
  assert.ok(ms.length >= 3 && ms.length <= 10);
  const m = ms[0];
  assert.equal(m.title, 'The Hobbit');
  assert.equal(m.coverUrl, 'https://covers.openlibrary.org/b/id/14627509-L.jpg');
  assert.equal(m.fields.ISBN, '9783608938180');
  assert.equal(m.credit.site, 'Open Library');
  assert.ok(m.id);
});

test('searchBooks caps at 10 and tolerates missing fields', async () => {
  const docs = Array.from({ length: 14 }, (_, i) => ({ key: `/works/${i}`, title: `T${i}` }));
  const ms = await searchBooks('x', { fetch: fakeFetch({ docs }) });
  assert.equal(ms.length, 10);
  assert.equal(ms[0].coverUrl, null);
  assert.equal('ISBN' in ms[0].fields, false);
});

test('failures give the source message', async () => {
  const boom = async () => { throw new Error('ECONNRESET'); };
  await assert.rejects(searchBooks('x', { fetch: boom }), { name: 'LookupError', message: "Open Library didn't answer; try again or fill it in by hand." });
  await assert.rejects(searchBooks('x', { fetch: fakeFetch('x', { status: 503 }) }), { message: 'Open Library had a problem (503); try again or fill it in by hand.' });
  await assert.rejects(searchBooks('x', { fetch: fakeFetch('<html>') }), { message: 'Open Library sent something unexpected; try again or fill it in by hand.' });
});

test('a slow source times out', async () => {
  const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(getJson('https://x.test/', { fetch: slow, timeoutMs: 20, source: 'Open Library' }),
    (e) => e instanceof LookupError && /didn't answer/.test(e.message));
});

test('getJson can POST a text body', async () => {
  const f = fakeFetch({ ok: 1 });
  const out = await getJson('https://x.test/', { fetch: f, method: 'POST', body: 'search "x";', source: 'S' });
  assert.deepEqual(out, { ok: 1 });
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.body, 'search "x";');
});
