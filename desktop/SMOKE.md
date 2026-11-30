# Mac app smoke checklist

Run once per change to `desktop/`, with the installed app
(`~/Applications/Vanilla Press.app`). Tick each line.

## Launch, preview, publish

- [ ] Stop any Vanilla Press started from a terminal.
- [ ] Open the app from Finder. "Starting Vanilla Press…" shows, then the editor.
- [ ] Build a preview of a site. The preview link opens in the default browser,
      not in the app window.
- [ ] Publish a site. It succeeds as it does from the terminal (`npm` and `git`
      are found).
- [ ] Edit menu shortcuts work in the editor: Cmd+Z, Cmd+X, Cmd+C, Cmd+V, Cmd+A.
- [ ] View menu: Reload, Back (Cmd+[), Forward (Cmd+]), Actual Size, Zoom In/Out.

## Window and menu bar

- [ ] Close the window. The Dock icon goes away, the menu-bar icon stays, and
      `curl -s http://127.0.0.1:3017/api/health` still answers.
- [ ] Menu-bar icon → Open Vanilla Press shows the window (and the Dock icon).
- [ ] Close it again, then open the app from Finder: the same window comes back
      (no second copy of the app).
- [ ] Menu-bar icon → Open in Browser opens `http://127.0.0.1:3017/`.
- [ ] Menu-bar icon → Show Log opens `~/Library/Logs/Vanilla Press/vanilla-press.log`
      in Console.
- [ ] Move and resize the window, quit, reopen: the size and position are kept.

## Quit leaves nothing behind

- [ ] Start a preview, then press Cmd+Q.
- [ ] `pgrep -fl 'bin/vp.js app'` shows nothing.
- [ ] `pgrep -fl 'npm|cook'` shows nothing the app started.

## Attached to a terminal Vanilla Press

- [ ] In a terminal: `cd ~/src/vanilla-press && node bin/vp.js app --port 3017`.
- [ ] Open the app. It shows the editor; the menu-bar menu says
      "Attached to a Vanilla Press started elsewhere" and has no
      Restart Vanilla Press.
- [ ] Quit the app. The terminal Vanilla Press is still running.
- [ ] Open the app again, then stop the terminal Vanilla Press (Ctrl+C). Within
      about 10 seconds the window shows the stopped page. Restart starts a
      Vanilla Press managed by the app.

## Port taken by something else

- [ ] With Vanilla Press stopped, run `python3 -m http.server 3017 --bind 127.0.0.1`.
- [ ] Open the app. It shows "Port 3017 is in use by another program." with no
      Restart button. Quit the app, stop the Python server.

## Server stops on its own

- [ ] With the app running, kill the server:
      `pkill -9 -f 'bin/vp.js app --port 3017'`.
- [ ] The window shows "Vanilla Press stopped" with the exit signal, the end of
      the log, a Restart button and a Show Log button. The menu-bar menu says
      "Vanilla Press stopped".
- [ ] Restart brings the editor back.

## Login

- [ ] Menu-bar icon → Start at Login is checked (on by default the first time),
      and `~/Library/LaunchAgents/com.vanillapress.desktop.plist` exists.
- [ ] Log out and back in. The app starts with no window, only the menu-bar
      icon; Open Vanilla Press shows the editor.
- [ ] Uncheck Start at Login (the plist is removed), log out and in: the app
      does not start. Check it again afterwards.
- [ ] Uncheck Start at Login. With the app running a server it started (not
      attached), log out. The logout completes (no "Vanilla Press interrupted
      logout"). After logging back in, `pgrep -fl 'bin/vp.js app'` shows
      nothing. Check Start at Login again afterwards. Check the log for
      `logout/shutdown: ...` vs `stopped Vanilla Press (...)` to record which
      event fired first.
- [ ] Test once with "Reopen windows when logging back in" left checked at
      logout. After login, note what you see (window or menu-bar icon only).

## Development runs (no GUI needed)

`VP_DESKTOP_SMOKE=1` starts the app normally, prints one line
(`SMOKE ok <url>` when the editor loaded, `SMOKE fail <reason>` when the
stopped or error page did), quits through the normal quit path and exits 0 or 1.
Keep dev runs away from the real app's state and port:

```sh
cd desktop
VP_DESKTOP_SMOKE=1 VP_DESKTOP_PORT=3217 \
VP_CONFIG_DIR="$(mktemp -d)" VP_DESKTOP_LOG_DIR="$(mktemp -d)" \
VP_SOURCE="$PWD/.." npx electron .
pgrep -fl 'bin/vp.js app --port 3217'   # expect nothing
```

Add `--hidden` after `.` to start with no window, as the login agent does; the
SMOKE line is still printed, and the log records `smoke: window visible=false`.
A dev Electron never registers itself as a login item; Start at Login is
disabled there.
