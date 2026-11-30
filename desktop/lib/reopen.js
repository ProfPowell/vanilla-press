// A login-hidden launch ignores activate / second-instance for this long, so a
// macOS "reopen windows" relaunch plus the LaunchAgent's `open` cannot pop the window.
export const HIDDEN_QUIET_MS = 30000;

export function shouldShowOnReopen({ launchedHidden, launchedAt, now }) {
  if (!launchedHidden) return true;
  return now - launchedAt >= HIDDEN_QUIET_MS;
}
