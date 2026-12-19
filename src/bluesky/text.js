// Text tools for Bluesky posts: grapheme counts, facets (UTF-8 byte ranges) and
// splitting a long post into a numbered thread. Pure functions, no I/O.
const LIMIT = 300;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** The pieces of `text` a reader sees as single characters. */
function graphemes(text) {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** How many characters a reader sees (Bluesky's 300 limit counts these). */
export function graphemeCount(text) {
  let n = 0;
  for (const _ of segmenter.segment(text)) n += 1; // eslint-disable-line no-unused-vars
  return n;
}

const LINK_RE = /https?:\/\/[^\s]+|(?<![\w/@.])www\.[^\s]+/gi;
const MENTION_RE = /(?<![\p{L}\p{N}_@/.])@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)/giu;
const TAG_RE = /(?<![\p{L}\p{N}_&#/])#([\p{L}\p{N}_]+)/gu;
const TRAILING = new Set('.,;:!?)"\''.split(''));

/** Facets as UTF-16 ranges, in text order. */
function scan(text) {
  const found = [];
  for (const m of text.matchAll(LINK_RE)) {
    let raw = m[0];
    while (raw.length && TRAILING.has(raw[raw.length - 1])) raw = raw.slice(0, -1);
    if (!/^https?:\/\/.+|^www\..+/i.test(raw)) continue;
    found.push({ start: m.index, end: m.index + raw.length, kind: 'link', value: /^www\./i.test(raw) ? `https://${raw}` : raw });
  }
  const overlaps = (s, e) => found.some((f) => s < f.end && e > f.start);
  for (const m of text.matchAll(MENTION_RE)) {
    const s = m.index;
    const e = s + m[0].length;
    if (!overlaps(s, e)) found.push({ start: s, end: e, kind: 'mention', value: m[1] });
  }
  for (const m of text.matchAll(TAG_RE)) {
    const s = m.index;
    const e = s + m[0].length;
    if (/^\d+$/.test(m[1]) || graphemeCount(m[1]) > 64 || overlaps(s, e)) continue;
    found.push({ start: s, end: e, kind: 'tag', value: m[1] });
  }
  return found.sort((a, b) => a.start - b.start);
}

/**
 * Links, mentions and tags with UTF-8 byte offsets (the leading @ or # is inside the range).
 * @param {string} text
 * @returns {Array<{ index: { byteStart: number, byteEnd: number }, kind: 'link'|'mention'|'tag', value: string }>}
 */
export function findFacets(text) {
  const bytes = (s) => Buffer.byteLength(text.slice(0, s), 'utf8');
  return scan(text).map((f) => ({ index: { byteStart: bytes(f.start), byteEnd: bytes(f.end) }, kind: f.kind, value: f.value }));
}

/** Cut `text` into pieces of at most `budget` graphemes, preferring paragraph, sentence, then space breaks. */
function chunk(text, budget) {
  const out = [];
  let rest = text.trim();
  while (rest) {
    const g = graphemes(rest);
    if (g.length <= budget) { out.push(rest); break; }
    const u = [0];
    for (const piece of g) u.push(u[u.length - 1] + piece.length);
    const facets = scan(rest);
    const inside = (c) => facets.some((f) => u[c] > f.start && u[c] < f.end);
    const usable = (c) => c > 0 && !inside(c) && rest.slice(0, u[c]).trim() !== '';
    const find = (test) => {
      for (let c = budget; c > 0; c -= 1) if (usable(c) && test(c)) return c;
      return 0;
    };
    let cut = find((c) => /^[ \t]*\r?\n[ \t]*\r?\n/.test(rest.slice(u[c])))
      || find((c) => /[.!?]$/.test(g[c - 1]) && /^\s/.test(g[c]))
      || find((c) => /^\s/.test(g[c]));
    if (!cut) {
      cut = budget;
      const hit = facets.find((f) => u[cut] > f.start && u[cut] < f.end);
      if (hit && hit.start > 0) {
        while (cut > 1 && u[cut] > hit.start) cut -= 1;
      }
    }
    out.push(rest.slice(0, u[cut]).trim());
    rest = rest.slice(u[cut]).trim();
  }
  return out;
}

/**
 * Split a post into parts of at most `limit` graphemes. A line holding only `---`
 * forces a break. With more than one part, " i/n" is appended inside the limit.
 * @param {string} text
 * @param {{ limit?: number }} [options]
 * @returns {string[]}
 */
export function splitPost(text, { limit = LIMIT } = {}) {
  const sections = text.split(/^[ \t]*---[ \t]*$/m).map((s) => s.trim()).filter(Boolean);
  if (sections.length === 0) return [];
  if (sections.length === 1 && graphemeCount(sections[0]) <= limit) return sections;
  for (let digits = 1; ; digits += 1) {
    const counter = 2 * digits + 2; // " 1/3"
    const parts = sections.flatMap((s) => chunk(s, Math.max(1, limit - counter)));
    if (String(parts.length).length > digits) continue;
    if (parts.length === 1) return parts;
    return parts.map((p, i) => `${p} ${i + 1}/${parts.length}`);
  }
}
