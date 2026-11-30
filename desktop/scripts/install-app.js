// Packages the desktop shell into "Vanilla Press.app" and installs it into
// ~/Applications (or $VP_APP_DIR). `--out <dir>` only packages, into <dir>.
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP = resolve(import.meta.dirname, '..');
const SOURCE_DIR = resolve(DESKTOP, '..');
const APP_NAME = 'Vanilla Press';

export function sourceJson(sourceDir) {
  if (!isAbsolute(sourceDir)) throw new Error(`sourceDir must be an absolute path, got "${sourceDir}"`);
  return JSON.stringify({ sourceDir }) + '\n';
}

export function appTarget(env = process.env) {
  return join(env.VP_APP_DIR || join(homedir(), 'Applications'), `${APP_NAME}.app`);
}

// Paths are relative to the app folder, with a leading slash.
export const IGNORED = [/^\/test(\/|$)/, /^\/out(\/|$)/, /^\/scripts(\/|$)/, /^\/node_modules(\/|$)/, /^\/SMOKE\.md$/, /^\/\.[^/]/];

// Packages into outDir; returns the path of the built .app.
async function packageApp({ outDir, packager }) {
  mkdirSync(outDir, { recursive: true });
  const extra = join(mkdtempSync(join(tmpdir(), 'vp-source-')), 'source.json');
  writeFileSync(extra, sourceJson(SOURCE_DIR));
  try {
    const run = packager ?? (await import('@electron/packager')).packager;
    const [built] = await run({
      dir: DESKTOP,
      out: outDir,
      name: APP_NAME,
      appBundleId: 'com.vanillapress.desktop',
      platform: 'darwin',
      arch: process.arch,
      icon: join(DESKTOP, 'assets', 'icon.icns'),
      extraResource: [extra],
      asar: false, // an ESM main, file: pages and a CJS preload all work as plain files
      prune: true,
      overwrite: true,
      ignore: IGNORED,
      quiet: true,
    });
    return join(built, `${APP_NAME}.app`);
  } finally {
    rmSync(dirname(extra), { recursive: true, force: true });
  }
}

export async function installApp({ outDir, env = process.env, packager, rename = renameSync } = {}) {
  const target = appTarget(env);
  const staging = `${target}.new`;
  const old = `${target}.old`;
  // An earlier run that crashed mid-swap leaves only .old: it is the working copy.
  if (existsSync(old) && !existsSync(target)) rename(old, target);
  const tempOut = outDir ? null : mkdtempSync(join(tmpdir(), 'vp-package-'));
  try {
    const built = await packageApp({ outDir: outDir ?? tempOut, packager });
    mkdirSync(dirname(target), { recursive: true });
    // Leftovers from an earlier crash.
    rmSync(staging, { recursive: true, force: true });
    if (existsSync(target)) rmSync(old, { recursive: true, force: true });
    cpSync(built, staging, { recursive: true, verbatimSymlinks: true });
    // Only now, with a complete copy in hand, is the old app swapped out.
    const had = existsSync(target);
    if (had) rename(target, old);
    try {
      rename(staging, target);
    } catch (e) {
      if (had) {
        try { rename(old, target); } catch (restoreErr) { e.cause = restoreErr; } // .old stays; the next run recovers it
      }
      throw e;
    }
    rmSync(old, { recursive: true, force: true });
    return target;
  } finally {
    if (tempOut) rmSync(tempOut, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  try {
    if (i > 0) {
      const built = await packageApp({ outDir: resolve(process.argv[i + 1] ?? 'out') });
      console.log(`Packaged ${built}`);
    } else {
      console.log(`Installed ${await installApp()}`);
    }
  } catch (e) {
    console.error(`install-app failed: ${e.message}`);
    process.exitCode = 1;
  }
}
