import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripLocation } from '../../src/media/strip-location.js';
import { inspectFile } from '../../src/media/inspect.js';

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const be16 = (n) => [(n >> 8) & 255, n & 255];
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n) => [n & 255, (n >> 8) & 255];
const le32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const flat = (p) => (Array.isArray(p) || ArrayBuffer.isView(p) ? [...p].flatMap(flat) : [p]);
const u8 = (...parts) => Uint8Array.from(parts.flatMap(flat));
const has = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text));

/** A big-endian Exif block: IFD0 with Orientation and a GPS pointer, then a GPS IFD with a latitude ref. */
function exifBlock(orientation, { little = false } = {}) {
  const w16 = little ? le16 : be16;
  const w32 = little ? le32 : be32;
  // TIFF header (8) + IFD0: count(2) + 2 entries(24) + next(4) = 38; GPS IFD at 38.
  const ifd0 = [w16(2),
    w16(0x0112), w16(3), w32(1), w16(orientation), [0, 0],
    w16(0x8825), w16(4), w32(1), w32(38),
    w32(0)];
  const gps = [w16(1), w16(0x0001), w16(2), w32(2), ascii('N'), [0, 0, 0], w32(0)];
  return u8(ascii('Exif'), [0, 0], ascii(little ? 'II' : 'MM'), w16(42), w32(8), ifd0, gps, ascii('GPSLatitude 40.7'));
}
const segment = (marker, payload) => u8([0xff, marker], be16(payload.length + 2), payload);
const XMP = u8(ascii('http://ns.adobe.com/xap/1.0/'), [0], ascii('<x:xmpmeta><exif:GPSLatitude>40,42N</exif:GPSLatitude></x:xmpmeta>'));
const SOF = segment(0xc0, u8([8], be16(30), be16(40), [1, 1, 0x11, 0]));
const SOS = segment(0xda, u8([1, 1, 0], [0, 63, 0]));
const SCAN = u8([0x12, 0xff, 0x00, 0x34, 0xff, 0xd9]);
const ICC = segment(0xe2, u8(ascii('ICC_PROFILE'), [0, 1, 1], ascii('colour')));

function jpegWith(...meta) {
  return u8([0xff, 0xd8], segment(0xe0, u8(ascii('JFIF'), [0, 1, 1, 0, 0, 1, 0, 1, 0, 0])), ...meta, ICC, SOF, SOS, SCAN);
}

/** The Orientation an Exif APP1 in `bytes` carries, or null when there is none. */
function orientationOf(bytes) {
  const b = Buffer.from(bytes);
  const at = b.indexOf(Buffer.from('Exif\0\0'));
  if (at < 0) return null;
  const t = at + 6;
  const little = b[t] === 0x49;
  const r16 = (o) => (little ? b.readUInt16LE(t + o) : b.readUInt16BE(t + o));
  const r32 = (o) => (little ? b.readUInt32LE(t + o) : b.readUInt32BE(t + o));
  const ifd = r32(4);
  for (let i = 0; i < r16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    if (r16(e) === 0x0112) return r16(e + 8);
  }
  return null;
}

test('JPEG: Exif GPS, XMP and IPTC are removed; JFIF, ICC, frame and scan are kept', () => {
  const iptc = segment(0xed, u8(ascii('Photoshop 3.0'), [0], ascii('8BIM City Springfield')));
  const input = jpegWith(segment(0xe1, exifBlock(1)), segment(0xe1, XMP), iptc);
  const out = stripLocation(input);
  for (const text of ['GPSLatitude', 'Springfield', 'xmpmeta', 'Exif']) assert.equal(has(out, text), false, text);
  for (const text of ['JFIF', 'ICC_PROFILE']) assert.equal(has(out, text), true, text);
  assert.ok(Buffer.from(out).subarray(out.length - SCAN.length).equals(Buffer.from(SCAN)), 'scan data untouched');
  const info = inspectFile(out, 'a.jpg');
  assert.equal(info.width, 40);
  assert.equal(info.height, 30);
});

test('JPEG: a rotated photo keeps only its Orientation, in either byte order', () => {
  for (const little of [false, true]) {
    const out = stripLocation(jpegWith(segment(0xe1, exifBlock(6, { little }))));
    assert.equal(has(out, 'GPSLatitude'), false);
    assert.equal(orientationOf(out), 6);
  }
});

test('JPEG without metadata comes back byte for byte', () => {
  const input = jpegWith();
  assert.deepEqual([...stripLocation(input)], [...input]);
});

test('a truncated JPEG is cut of its metadata as far as it goes and never throws', () => {
  const input = jpegWith(segment(0xe1, exifBlock(1)));
  for (let n = 2; n < input.length; n += 7) assert.doesNotThrow(() => stripLocation(input.subarray(0, n)));
  const cut = input.subarray(0, input.indexOf(0xe1) + 6); // inside the Exif segment
  assert.equal(has(stripLocation(cut), 'Exif'), false);
});

const crc = () => [0, 0, 0, 0];
const chunk = (type, data) => u8(be32(data.length), ascii(type), data, crc());
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test('PNG: eXIf and text chunks are removed; image chunks are kept', () => {
  const ihdr = chunk('IHDR', u8(be32(40), be32(30), [8, 6, 0, 0, 0]));
  const input = u8(PNG_SIG, ihdr,
    chunk('eXIf', exifBlock(1).subarray(6)),
    chunk('iTXt', u8(ascii('XML:com.adobe.xmp'), [0, 0, 0, 0, 0], ascii('GPSLatitude'))),
    chunk('tEXt', u8(ascii('Location'), [0], ascii('Springfield'))),
    chunk('IDAT', u8([1, 2, 3])), chunk('IEND', u8()));
  const out = stripLocation(input);
  for (const text of ['GPSLatitude', 'Springfield', 'eXIf', 'iTXt', 'tEXt']) assert.equal(has(out, text), false, text);
  for (const text of ['IHDR', 'IDAT', 'IEND']) assert.equal(has(out, text), true, text);
  assert.equal(inspectFile(out, 'a.png').width, 40);
});

const riff = (form, rest) => u8(ascii('RIFF'), le32(4 + rest.length), ascii(form), rest);
const wchunk = (type, data) => u8(ascii(type), le32(data.length), data, data.length % 2 ? [0] : []);

test('WebP: EXIF and XMP chunks are removed, the flags and RIFF size follow', () => {
  const vp8x = u8([0x08 | 0x04, 0, 0, 0], [39, 0, 0], [29, 0, 0]);
  const input = riff('WEBP', u8(wchunk('VP8X', vp8x), wchunk('VP8L', u8([0x2f, 1, 2, 3, 4])),
    wchunk('EXIF', exifBlock(1).subarray(6)), wchunk('XMP ', u8(ascii('GPSLatitude!')))));
  const out = Buffer.from(stripLocation(input));
  assert.equal(has(out, 'GPSLatitude'), false);
  assert.equal(has(out, 'EXIF'), false);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  assert.equal(out[20] & 0x0c, 0, 'EXIF and XMP flags cleared');
  assert.equal(inspectFile(out, 'a.webp').width, 40);
});

test('other files come back unchanged', () => {
  const gif = u8(ascii('GIF89a'), le16(4), le16(4), [0, 0, 0]);
  assert.equal(stripLocation(gif), gif);
  const pdf = u8(ascii('%PDF-1.7 GPSLatitude'));
  assert.equal(stripLocation(pdf), pdf);
});
