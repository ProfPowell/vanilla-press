/**
 * Make an image small enough for Bluesky (blobs of at most 1,000,000 bytes),
 * re-encoding with macOS `sips` when it is too big.
 *
 * @module bluesky/images
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const MAX_BLOB_BYTES = 1_000_000;
const EDGES = [2000, 1600, 1200];
const QUALITIES = [80, 70];

const EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heif': 'heif', 'image/tiff': 'tiff', 'image/bmp': 'bmp', 'image/avif': 'avif',
};
const execFileP = promisify(execFile);
const defaultRun = async (cmd, args) => { await execFileP(cmd, args); };

/**
 * @param {Uint8Array} bytes
 * @param {string} mimeType
 * @param {{ run?: (cmd: string, args: string[]) => Promise<void> }} [opts]
 * @returns {Promise<{ bytes: Uint8Array, mimeType: string }>}
 */
export async function fitForBluesky(bytes, mimeType, { run = defaultRun } = {}) {
  if (bytes.length <= MAX_BLOB_BYTES) return { bytes, mimeType };
  const dir = await mkdtemp(join(tmpdir(), 'vp-bsky-img-'));
  try {
    // sips goes by the extension, so give the input the one its type has.
    const input = join(dir, `in.${EXTENSIONS[String(mimeType).toLowerCase()] || 'img'}`);
    await writeFile(input, bytes);
    for (const edge of EDGES) {
      for (const q of QUALITIES) {
        const out = join(dir, `out-${edge}-${q}.jpg`);
        await run('sips', ['-Z', String(edge), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(q), input, '--out', out]);
        const made = new Uint8Array(await readFile(out));
        if (made.length <= MAX_BLOB_BYTES) return { bytes: made, mimeType: 'image/jpeg' };
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  throw new Error('Image too large for Bluesky');
}
