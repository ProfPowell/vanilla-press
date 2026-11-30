import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

// Where the Vanilla Press source lives: VP_SOURCE, else (packaged) the folder
// recorded in source.json, else (development) the folder above desktop/.
// A packaged app never falls back to the dev path: it throws instead.
export function resolveSourceDir({ env, isPackaged, resourcesPath, devDir, readFile = (p) => readFileSync(p, 'utf8') }) {
  if (env.VP_SOURCE) return resolve(env.VP_SOURCE);
  if (!isPackaged) return resolve(devDir, '..');
  const file = join(resourcesPath, 'source.json');
  const hint = 'Re-run `npm run install-app` in desktop/, or set VP_SOURCE.';
  let dir;
  try {
    dir = JSON.parse(readFile(file)).sourceDir;
  } catch (e) {
    throw new Error(`Could not read ${file}: ${e.message}. ${hint}`);
  }
  if (typeof dir !== 'string' || !isAbsolute(dir)) {
    throw new Error(`${file} has no absolute "sourceDir". ${hint}`);
  }
  return resolve(dir);
}
