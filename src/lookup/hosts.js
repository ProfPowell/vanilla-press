import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

/** True when an IP literal is loopback, private, link-local, CGNAT, unspecified or an IPv4-mapped form of those. */
export function isPrivateAddress(addr) {
  let a = String(addr).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = /^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) a = mapped[1];
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16);
    a = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const v = isIP(a);
  if (v === 4) {
    const [p, q] = a.split('.').map(Number);
    return p === 0 || p === 10 || p === 127 || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31)
      || (p === 192 && q === 168) || (p === 100 && q >= 64 && q <= 127) || p >= 224;
  }
  if (v === 6) {
    if (a === '::' || a === '::1') return true;
    const first = parseInt(a.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return true; // not an address we understand
}

/**
 * Whether a URL may be fetched for a cover: https only, and no host that is or
 * resolves to a private address.
 * @param {string|URL} url
 * @param {(host: string, opts: object) => Promise<{address: string}[]>} [lookupHost]
 */
export async function isSafeCoverUrl(url, lookupHost = lookup) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return !isPrivateAddress(host);
  try {
    const addrs = await lookupHost(host, { all: true });
    return Array.isArray(addrs) && addrs.length > 0 && addrs.every((x) => !isPrivateAddress(x.address));
  } catch {
    return false;
  }
}
