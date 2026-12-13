/**
 * Fill a collection item's form from a lookup match. Pure and browser-safe:
 * only empty places are filled, only existing choices are picked, and
 * nothing passed in is changed.
 *
 * @module catalogs/lookup-fill
 */

/** Which lookup a catalog gets: 'books', 'games' or null. */
export function lookupKind(catalog) {
  const key = catalog?.design?.lookup;
  if (key === 'off') return null;
  if (key === 'books' || key === 'games') return key;
  if (catalog?.template === 'books') return 'books';
  if (catalog?.template === 'retro-games') return 'games';
  return null;
}

/** Lower-cased source name -> the name of a System choice in the template. */
export const SYSTEM_ALIASES = {
  'nintendo entertainment system': 'NES',
  'nintendo entertainment system (nes)': 'NES',
  'family computer': 'NES',
  famicom: 'NES',
  'super nintendo entertainment system': 'SNES',
  'super nintendo entertainment system (snes)': 'SNES',
  'super nintendo': 'SNES',
  'super famicom': 'SNES',
  'nintendo 64 (n64)': 'Nintendo 64',
  n64: 'Nintendo 64',
  'nintendo gamecube': 'GameCube',
  'game boy (gb)': 'Game Boy',
  gb: 'Game Boy',
  'game boy advance (gba)': 'Game Boy Advance',
  gba: 'Game Boy Advance',
  'sega master system': 'Master System',
  'sega mega drive/genesis': 'Genesis',
  'sega genesis': 'Genesis',
  'mega drive': 'Genesis',
  'sega mega drive': 'Genesis',
  'sega saturn': 'Saturn',
  'sega dreamcast': 'Dreamcast',
  'sega game gear': 'Game Gear',
  'playstation 1': 'PlayStation',
  psx: 'PlayStation',
  ps1: 'PlayStation',
  'sony playstation': 'PlayStation',
  'playstation 2': 'PlayStation 2',
  ps2: 'PlayStation 2',
  'atari 2600': '2600',
  'atari 7800': '7800',
  'atari lynx': 'Lynx',
};

/** Lower-cased source genre -> the name of a Genre choice in the template. */
export const GENRE_ALIASES = {
  'role-playing (rpg)': 'Role-playing',
  rpg: 'Role-playing',
  'role playing': 'Role-playing',
  platform: 'Platformer',
  platformer: 'Platformer',
  "shoot 'em up": 'Shooter',
  'shoot-em-up': 'Shooter',
  'hack and slash/beat \'em up': 'Action',
  "beat 'em up": 'Action',
  sport: 'Sports',
  racing: 'Racing',
  puzzle: 'Puzzle',
  fighting: 'Fighting',
  adventure: 'Adventure',
  'point-and-click': 'Adventure',
};

const ALIASES = { System: SYSTEM_ALIASES, Genre: GENRE_ALIASES };
const SINGLE = new Set(['System']);

const norm = (s) => String(s ?? '').trim().toLowerCase();
const isEmpty = (v) => v === undefined || v === null || v === '';

function flatten(choices, parents = [], out = []) {
  for (const c of choices ?? []) {
    out.push({ choice: c, parents, depth: parents.length });
    flatten(c.children, [...parents, c], out);
  }
  return out;
}

function fieldValue(field, raw) {
  if (isEmpty(raw)) return undefined;
  switch (field.type) {
    case 'number': {
      if (typeof raw !== 'number' && typeof raw !== 'string') return undefined;
      if (typeof raw === 'string' && raw.trim() === '') return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    case 'text':
      return String(raw);
    case 'choice': {
      const hit = (field.options ?? []).find((o) => norm(o) === norm(raw));
      return hit;
    }
    default:
      return undefined;
  }
}

const words = (s) => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');

/** Whole-word, case-insensitive containment either way. */
function related(a, b) {
  const x = words(a);
  const y = words(b);
  return x !== '' && y !== '' && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
}

/**
 * @returns {{draft: Object, filled: string[], notInLists: string[], unsure: string[]}}
 */
export function fillFromMatch(design, draft, match) {
  const out = {
    ...draft,
    fields: { ...(draft?.fields ?? {}) },
    categories: { ...(draft?.categories ?? {}) },
  };
  const filled = [];
  const notInLists = [];
  const unsure = [];
  const once = (arr, v) => { if (!arr.includes(v)) arr.push(v); };

  if (!String(draft?.title ?? '').trim() && String(match?.title ?? '').trim()) {
    out.title = String(match.title);
    filled.push('Title');
  }

  const mfields = match?.fields ?? {};
  const mlists = match?.lists ?? {};

  for (const f of design?.fields ?? []) {
    if (!Object.hasOwn(mfields, f.label)) continue;
    if (!isEmpty(out.fields[f.id])) continue;
    const v = fieldValue(f, mfields[f.label]);
    if (v === undefined) continue;
    out.fields[f.id] = v;
    filled.push(f.label);
  }

  for (const list of design?.lists ?? []) {
    if (!Object.hasOwn(mlists, list.label)) continue;
    if ((out.categories[list.id] ?? []).length > 0) continue;
    const names = (mlists[list.label] ?? []).map((n) => String(n ?? '').trim()).filter(Boolean);
    const aliases = ALIASES[list.label] ?? {};
    const all = flatten(list.choices);
    const context = [
      ...Object.values(mfields),
      ...Object.entries(mlists).flatMap(([label, vals]) => (label === list.label ? [] : vals)),
    ].filter((v) => typeof v === 'string');

    const picks = [];
    const ambiguous = [];
    const missing = [];
    for (const name of names) {
      const target = norm(aliases[norm(name)] ?? name);
      const cands = all.filter((e) => norm(e.choice.label) === target);
      if (cands.length === 0) { missing.push(name); continue; }
      let hit = cands.length === 1 ? cands[0] : null;
      if (!hit) {
        // Same name under several parents: use the other values to choose.
        const sys = (mlists[list.label] ?? []).filter((n) => typeof n === 'string' && n !== name);
        const pool = [...context, ...sys];
        const fit = cands.filter((e) => e.parents.some((p) => pool.some((v) => related(p.label, v))));
        if (fit.length === 1) hit = fit[0];
      }
      if (hit) { if (!picks.some((p) => p.choice.id === hit.choice.id)) picks.push(hit); }
      else once(ambiguous, name);
    }

    if (SINGLE.has(list.label)) {
      // At most one choice: exactly one candidate is picked, several are the owner's call.
      if (picks.length === 1 && ambiguous.length === 0) {
        out.categories[list.id] = [picks[0].choice.id];
        filled.push(list.label);
      } else {
        for (const p of picks) once(unsure, p.choice.label);
        for (const n of ambiguous) once(unsure, n);
      }
      if (picks.length === 0 && ambiguous.length === 0) for (const n of missing) once(notInLists, n);
    } else {
      if (picks.length) {
        out.categories[list.id] = picks.map((p) => p.choice.id);
        filled.push(list.label);
      }
      for (const n of ambiguous) once(unsure, n);
      // A book's subjects are many and loose; only genres that match a choice are used.
      if (!(match?.source === 'openlibrary' && list.label === 'Genre')) for (const n of missing) once(notInLists, n);
    }
  }

  return { draft: out, filled, notInLists, unsure };
}
