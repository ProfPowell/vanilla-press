// Record keys for Bluesky posts: the standard atproto TID. 53 bits of
// microseconds since the epoch, then 10 bits of clock id, in base32-sortable
// text (13 characters), so keys sort by time.
const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
let lastMicros = 0;

/**
 * A new record key.
 * @param {number} [nowMicros] microseconds since the epoch (default: now, never repeating in this process)
 * @param {number} [clockId] 0-1023 (default: random)
 * @returns {string} 13 characters from `234567abcdefghijklmnopqrstuvwxyz`
 */
export function newTid(nowMicros, clockId) {
  let micros = nowMicros;
  if (micros === undefined) {
    micros = Math.max(Date.now() * 1000, lastMicros + 1);
    lastMicros = micros;
  }
  const clock = clockId === undefined ? Math.floor(Math.random() * 1024) : clockId & 1023;
  let n = (BigInt(Math.floor(micros)) << 10n) | BigInt(clock);
  let out = '';
  for (let i = 0; i < 13; i += 1) {
    out = ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}
