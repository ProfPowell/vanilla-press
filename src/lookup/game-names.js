const SYSTEMS = [
  'Nintendo Entertainment System', 'Super Nintendo', 'Nintendo 64', 'Nintendo Switch', 'Nintendo DS', 'Nintendo 3DS', 'Nintendo Wii U', 'Nintendo Wii', 'Nintendo GameCube',
  'Game Boy Advance', 'Game Boy Color', 'Game Boy', 'GameCube', 'Wii U', 'Wii', 'Switch',
  'PlayStation 5', 'PlayStation 4', 'PlayStation 3', 'PlayStation 2', 'PlayStation Vita', 'PlayStation', 'PSP', 'PS5', 'PS4', 'PS3', 'PS2', 'PS1',
  'Xbox Series X', 'Xbox 360', 'Xbox One', 'Xbox',
  'Sega Genesis', 'Sega Dreamcast', 'Sega Saturn', 'Sega CD', 'Master System', 'Game Gear', 'Dreamcast', 'Genesis', 'Saturn',
  'Atari 2600', 'Atari 7800', 'Atari Lynx', 'Atari Jaguar', 'NES', 'SNES', 'N64', 'GBA', 'GBC', '3DS', 'NDS', 'DS', 'PC',
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// longest names first so "Nintendo Wii U" wins over "Wii"
const ORDERED = [...SYSTEMS].sort((a, b) => b.length - a.length);
const SYSTEM_RE = new RegExp(`(?:^|[\\s-])(?:Nintendo\\s+|Sony\\s+)?(${ORDERED.map(escapeRe).join('|')})\\s*$`, 'i');

/**
 * Turn a store product name into a title to search for and the system it names.
 * Drops (parenthesised) and [bracketed] notes, then a trailing system name.
 * @param {string} name
 * @returns {{ query: string, system: string|null }}
 */
export function cleanProductName(name) {
  let s = String(name ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  let system = null;
  const m = SYSTEM_RE.exec(s);
  if (m) {
    system = ORDERED.find((x) => x.toLowerCase() === m[1].toLowerCase()) ?? m[1];
    s = s.slice(0, m.index);
  }
  s = s.replace(/[\s\-–:,]+$/, '').trim();
  return { query: s, system };
}
