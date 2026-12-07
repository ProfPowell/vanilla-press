/**
 * Removes the metadata that can say where a photo was taken before it is stored: Exif
 * (GPS among it), XMP, IPTC and PNG text. A phone photo's turn (Exif Orientation) is kept,
 * so it still shows the right way up; colour profiles and the image itself are untouched.
 * JPEG, PNG and WebP only; anything else comes back as it is. Never throws: a file it
 * cannot follow to the end keeps what it could read cleanly, less the metadata found.
 * Browser-safe: no node: imports.
 * @module strip-location
 */

const be16 = (b, at) => (b[at] << 8) | b[at + 1];
const be32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const le32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const ascii = (b, at, len) => String.fromCharCode(...b.subarray(at, at + len));
const startsWith = (b, sig) => b.length >= sig.length && sig.every((v, i) => b[i] === v);

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} the same bytes when there was nothing to remove
 */
export function stripLocation(bytes) {
  try {
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) return stripJpeg(bytes);
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return stripPng(bytes);
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return stripWebp(bytes);
  } catch {
    // Unreadable as its type: stored as given, like any file the browser cannot show.
  }
  return bytes;
}

/** The Orientation (2-8) in an Exif APP1 payload ("Exif\0\0" + TIFF), or null. */
function exifOrientation(p) {
  if (p.length < 14 || ascii(p, 0, 6) !== 'Exif\0\0') return null;
  const t = 6;
  const little = p[t] === 0x49 && p[t + 1] === 0x49;
  if (!little && !(p[t] === 0x4d && p[t + 1] === 0x4d)) return null;
  const r16 = (o) => (t + o + 2 <= p.length ? (little ? p[t + o] | (p[t + o + 1] << 8) : be16(p, t + o)) : null);
  const r32 = (o) => (t + o + 4 <= p.length ? (little ? le32(p, t + o) : be32(p, t + o)) : null);
  const ifd = r32(4);
  const count = ifd == null ? null : r16(ifd);
  if (count == null) return null;
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (r16(e) === 0x0112 && r16(e + 2) === 3) {
      const v = r16(e + 8);
      return v >= 2 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** An APP1 segment holding a big-endian Exif with Orientation alone. */
function orientationSegment(v) {
  return Uint8Array.from([
    0xff, 0xe1, 0, 34,
    0x45, 0x78, 0x69, 0x66, 0, 0, // Exif\0\0
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, // MM, 42, IFD0 at 8
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, // one entry: Orientation, SHORT, 1, v
    0, 0, 0, 0, // no next IFD
  ]);
}

// APP1 (Exif, XMP) and APP13 (Photoshop IPTC) can carry where a photo was taken.
const JPEG_DROP = new Set([0xe1, 0xed]);

function stripJpeg(b) {
  const n = b.length;
  const parts = [b.subarray(0, 2)];
  let insertAt = 1;
  let orientation = null;
  let dropped = false;
  let i = 2;
  while (i < n) {
    if (b[i] !== 0xff) { parts.push(b.subarray(i)); break; }
    let j = i;
    while (j < n && b[j] === 0xff) j++;
    if (j >= n) { parts.push(b.subarray(i)); break; }
    const marker = b[j];
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { parts.push(b.subarray(i, j + 1)); i = j + 1; continue; }
    if (marker === 0xd9 || j + 3 > n) { parts.push(b.subarray(i)); break; }
    const end = j + 1 + be16(b, j + 1);
    const drop = JPEG_DROP.has(marker);
    if (end > n) {
      if (drop) dropped = true; else parts.push(b.subarray(i));
      break;
    }
    if (drop) {
      dropped = true;
      if (marker === 0xe1 && orientation == null) orientation = exifOrientation(b.subarray(j + 3, end));
    } else {
      parts.push(b.subarray(i, end));
      if (marker === 0xe0 && insertAt === parts.length - 1) insertAt = parts.length;
    }
    i = end;
    if (marker === 0xda) { parts.push(b.subarray(i)); break; } // the scan: image data to the end
  }
  if (!dropped) return b;
  if (orientation) parts.splice(insertAt, 0, orientationSegment(orientation));
  return concat(parts);
}

// eXIf is Exif; tEXt, zTXt and iTXt hold XMP and free text such as a place name.
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt']);

function stripPng(b) {
  const parts = [b.subarray(0, 8)];
  let dropped = false;
  let i = 8;
  while (i < b.length) {
    if (i + 8 > b.length) { parts.push(b.subarray(i)); break; }
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + be32(b, i);
    const drop = PNG_DROP.has(type);
    if (drop) dropped = true;
    if (end > b.length) { if (!drop) parts.push(b.subarray(i)); break; }
    if (!drop) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return dropped ? concat(parts) : b;
}

const WEBP_DROP = new Set(['EXIF', 'XMP ']);
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(b) {
  const parts = [];
  let dropped = false;
  let i = 12;
  while (i < b.length) {
    if (i + 8 > b.length) { parts.push(b.subarray(i)); break; }
    const type = ascii(b, i, 4);
    const size = le32(b, i + 4);
    const end = i + 8 + size + (size % 2);
    const drop = WEBP_DROP.has(type);
    if (drop) dropped = true;
    if (end > b.length) { if (!drop) parts.push(b.subarray(i)); break; }
    if (!drop) {
      const piece = b.subarray(i, end);
      if (type === 'VP8X' && size >= 1) {
        const copy = piece.slice();
        copy[8] &= ~(VP8X_EXIF | VP8X_XMP);
        parts.push(copy);
      } else parts.push(piece);
    }
    i = end;
  }
  if (!dropped) return b;
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  out.set(body, 12);
  const size = 4 + body.length;
  out[4] = size & 255; out[5] = (size >> 8) & 255; out[6] = (size >> 16) & 255; out[7] = (size >>> 24) & 255;
  return out;
}
