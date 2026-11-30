// Start at Login as a user LaunchAgent: at login launchd runs
// `open -a <app> --args --hidden`, so the app starts with no window.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const LABEL = 'com.vanillapress.desktop';
const DEFAULT_DIR = join(homedir(), 'Library', 'LaunchAgents');
const plistPath = (dir) => join(dir, `${LABEL}.plist`);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

export function agentPlist(appPath) {
  const args = ['/usr/bin/open', '-a', appPath, '--args', '--hidden'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;
}

export function isEnabled({ dir = DEFAULT_DIR } = {}) {
  return existsSync(plistPath(dir));
}

export function enable(appPath, { dir = DEFAULT_DIR } = {}) {
  mkdirSync(dir, { recursive: true });
  const tmp = `${plistPath(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, agentPlist(appPath));
  renameSync(tmp, plistPath(dir));
}

export function disable({ dir = DEFAULT_DIR } = {}) {
  rmSync(plistPath(dir), { force: true });
}

// The .app bundle that contains an executable, or null outside a bundle.
export function appBundlePath(execPath) {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(String(execPath));
  return m ? m[1] : null;
}
