import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT = Object.freeze({ width: 1280, height: 860 });

const configDir = (env) => env?.VP_CONFIG_DIR || join(homedir(), '.config', 'vanilla-press');
const statePath = (env) => join(configDir(env), 'desktop-window.json');
const isInt = (n) => Number.isInteger(n);

export function loadWindowState(env = process.env) {
  try {
    const s = JSON.parse(readFileSync(statePath(env), 'utf8'));
    if (!isInt(s?.width) || !isInt(s?.height) || s.width < 200 || s.height < 150) return { ...DEFAULT };
    const out = { width: s.width, height: s.height };
    if (isInt(s.x) && isInt(s.y)) { out.x = s.x; out.y = s.y; }
    return out;
  } catch {
    return { ...DEFAULT };
  }
}

export function saveWindowState({ width, height, x, y }, env = process.env) {
  const path = statePath(env);
  mkdirSync(configDir(env), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ width, height, x, y }) + '\n');
  renameSync(tmp, path);
}
