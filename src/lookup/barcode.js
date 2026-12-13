// Read a shop barcode from a photo. The engine (zxing-wasm) is loaded from
// node_modules on disk, never from a CDN, so it works offline.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

let ready = null;

async function engine() {
  if (!ready) {
    ready = (async () => {
      const require = createRequire(import.meta.url);
      // dist/{cjs,es}/reader/index.js -> dist/reader/zxing_reader.wasm
      const wasmPath = join(dirname(require.resolve('zxing-wasm/reader')), '..', '..', 'reader', 'zxing_reader.wasm');
      const wasmBinary = readFileSync(wasmPath);
      const mod = await import('zxing-wasm/reader');
      await mod.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
      return mod;
    })();
    ready.catch(() => { ready = null; });
  }
  return ready;
}

export async function readBarcode(bytes) {
  try {
    const { readBarcodes } = await engine();
    const found = await readBarcodes(new Blob([bytes]), {
      formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'],
      tryRotate: true,
      tryInvert: false,
      maxNumberOfSymbols: 1,
    });
    const hit = found.find((r) => r.isValid && /^\d+$/.test(r.text));
    if (!hit) return null;
    // A UPC-A is an EAN-13 with a leading 0; the engine reports it that way.
    return hit.text.length === 13 && hit.text[0] === '0' ? hit.text.slice(1) : hit.text;
  } catch {
    return null;
  }
}
