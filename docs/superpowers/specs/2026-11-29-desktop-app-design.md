# Vanilla Press desktop app (Electron) — design

Date: 2026-11-29. Status: draft for owner review.

## Intent

The owner wants Vanilla Press to be "easy to use locally": a Mac app they
double-click, with no terminal, no command to remember and no port to type.
Today it starts with `cd ~/src/vanilla-press && node bin/vp.js app --port 3017`
and runs in a browser tab. It is for the owner alone, on their own Mac, "for
now" (owner, 2026-11-29).

It also has to suit the next Collections step: phone capture at home, where the
phone talks to Vanilla Press on the Mac in the game room. That only works while
Vanilla Press is running, so the app should keep it running without the owner
thinking about it.

## Goals

- A `Vanilla Press.app` in `~/Applications` that opens the editor in its own
  window. Double-click, Dock or Spotlight all work.
- It runs Vanilla Press **from the source folder** `~/src/vanilla-press`. A code
  change there (a `git pull`, an edit) takes effect the next time Vanilla Press
  restarts. The app itself is rebuilt only when the desktop shell changes.
- It keeps running in the menu bar after its window is closed, and starts at
  login, so it is up whenever the Mac is.
- It finds `node`, `npm` and `git` the way the owner's terminal does, so site
  builds, the preview and publishing work exactly as they do from the terminal.
- When the server stops unexpectedly, the app says so, shows the end of the log,
  and offers Restart.
- `vp app` and every other `vp` command keep working from the terminal, unchanged.

## Non-goals

- Anyone else installing it: no signing, notarization, installer, auto-update,
  Windows or Linux. ("Just for me for now.")
- Phone capture itself and the home-network switch (Collections Phase 2). The
  app only has to not get in their way.
- Changes to the editor's pages. The window shows the same web UI as the browser.
- Bundling Node or Vanilla Press inside the `.app`.

## Anti-goals (a failure even if it works)

- A second copy of `node_modules`, or a database driver rebuilt for Electron,
  that drifts from what the tests and the `vp` command use. The owner should
  never have to rebuild something to keep the app and the terminal both working.
- Quitting the app while it leaves a site build, a preview server or a git
  operation orphaned or half-done.
- A Dock-launched app that cannot find `npm` and fails at the first preview.

## Constraints

- Vanilla Press: Node (owner runs v25), ES modules, `better-sqlite3` (native).
  The app server is `startApp({ port })` in `src/app/server.js`; `vp app` wraps
  it (`src/cli/run.js` `cmdApp`), prints `Vanilla Press is running at <url>`,
  opens the browser unless `VP_NO_OPEN=1`, and shuts down cleanly on a signal.
  The program server binds at port + 1.
- Vanilla Press runs `npm` (site install, build, the `cook dev` preview) and
  `git` (publish, sync) as child processes in their own process groups.
- Machine-local config lives in `~/.config/vanilla-press/` (`VP_CONFIG_DIR`).
- The owner's port is 3017 (program server 3018). The site preview runs on its
  own port (4100 by default). The owner sometimes runs a separate preview on
  4180; the app never touches it.
- Collections spec constraint (2026-11-26): nothing in Vanilla Press may stop it
  running inside Electron. Approach A below satisfies that by not loading
  Vanilla Press into Electron at all.

## Approaches

Three were considered (owner picked A, 2026-11-29):

- **A. Electron shell starts Vanilla Press as a child process (chosen).**
  Electron provides the window, the menu-bar icon and process supervision. It
  runs `node bin/vp.js app` with the owner's own Node. No native module is
  rebuilt, and the same `node_modules` serves the app, the tests and the CLI. A
  server crash leaves the app alive to report it and restart. Cost: finding the
  owner's Node from a Dock launch, which is needed for `npm` anyway.
- **B. Vanilla Press inside Electron's main process** (`startApp()` called
  directly). One process, but `better-sqlite3` would have to be built for
  Electron's Node (around 22) while the tests and CLI need it built for Node 25.
  That means two installs that drift: the anti-goal above.
- **C. No Electron:** a plain launcher `.app` plus a login item that starts the
  server and opens a browser tab. Cheapest, but still a browser tab with no
  window or menu bar; the owner asked for Electron.

## The design (decided)

### Where it lives and how it is built

- A `desktop/` folder in the Vanilla Press repo with its **own** `package.json`
  and `node_modules` (Electron and the packager). The root `npm install` and the
  test suite do not install or load Electron.
- `npm run install-app` (in `desktop/`) packages the shell into
  `~/Applications/Vanilla Press.app`, replacing any earlier copy. The packaged
  shell knows the source folder: by default the repo it was built from, recorded
  at package time. `VP_SOURCE` overrides it.
- The shell contains no Vanilla Press code. Every Vanilla Press change goes live
  at the next server restart (menu: Restart Vanilla Press, or quit and reopen).

### Starting Vanilla Press

1. Read the owner's login-shell environment once at startup by running
   `$SHELL -ilc` and printing the environment (or `/bin/zsh` when `SHELL` is
   unset). Use its `PATH` (and the rest of that environment) for the server and
   everything it spawns. If that fails or `node` is not found, show a clear error
   window naming what was missing, instead of a blank window. The same window
   appears when that `node` is older than the `engines` range in Vanilla
   Press's `package.json` (my call).
2. If something already answers on port 3017 **and it is Vanilla Press**
   (checked with a new `GET /api/health` that returns
   `{ "app": "vanilla-press" }`, my call; see Changes below) (the
   owner started it from a terminal), show that one in the window and do not
   manage it: no Restart, and Quit leaves it running. The menu says "Attached to
   a Vanilla Press started elsewhere". If the port is taken by something else,
   show an error naming the port. If an attached Vanilla Press later stops, the
   app shows the stopped page; its Restart starts a managed one (my call).
3. Otherwise start `node bin/vp.js app --port 3017` in the source folder with
   `VP_NO_OPEN=1`, in its own process group. Send stdout and stderr to
   `~/Library/Logs/Vanilla Press/vanilla-press.log`, appending and rotating at
   about 5 MB with one old copy kept.
4. Read the server's `Vanilla Press is running at <url>` line for its real
   address, because `vp app` moves to the next free port when 3017 is taken
   between the check and the bind. Use that address for the window, and show
   "Running on port N, not 3017" in the menu when it differs (my call). Poll that
   address's `/api/health` until it answers. Show a small "Starting…" page
   meanwhile. If it doesn't answer within 30 seconds, or the process exits first,
   show the "stopped" page (below).

### The window

- One main window that loads the editor at `http://127.0.0.1:3017/`. Its size and
  position are remembered between launches.
- A standard macOS app menu, with Edit (undo, cut, copy, paste, select all; these
  shortcuts don't work in Electron without it), View (reload, back, forward,
  actual size, zoom) and Window menus.
- Links and `window.open` to anything that is not the app's own origin open in
  the default browser. That covers the live site, the preview on its own port,
  GitHub and the help pages. In-page previews and iframes the editor shows
  inside itself are untouched.
- Native `alert`/`confirm`/file inputs work as in a browser; the editor needs no
  change.

### Menu bar and lifetime

- A menu-bar icon is always present while the app runs. Its menu:
  - Open Vanilla Press
  - Open in Browser, which opens the same address in the default browser
  - Restart Vanilla Press (hidden when attached)
  - Show Log, which opens the log file in Console
  - Start at Login, a checkmark item that is on by default
  - Quit Vanilla Press
- Closing the window keeps the server running; the Dock icon goes away and the
  menu-bar icon stays. Opening the app again, or Open Vanilla Press, shows the
  window again. A second launch focuses the running app (single instance).
- At login the app starts with no window, just the menu bar.

### Stopping

- Quit (menu, Cmd+Q, logout, shutdown) sends SIGTERM to the server. `vp app`
  already shuts down cleanly on SIGTERM: it closes the sites, stops the preview
  and the program server, and finishes its backups. Wait up to 15 seconds.
  - If it is still running, send a second SIGTERM. `vp app` exits at once on a
    second signal, and its exit handler kills the previews. Wait 3 seconds.
  - Last resort: list every descendant of the server, then SIGKILL the server
    and each descendant's process group. Use `pgrep -P` recursively, and collect
    the list before killing anything. `npm` and the preview run `detached`, in
    groups of their own, so killing the server's group alone would orphan them
    (my call).
- If the server exits on its own, the window shows a local "Vanilla Press
  stopped" page with the exit code, the last 40 lines of the log, a Restart
  button, and a Show Log button. The menu-bar icon shows the same state. No
  automatic restart loop. (My call: a crash during development is usually a code
  error the owner is fixing, and restarting it in a loop would hide it.)

### Changes to Vanilla Press itself

One, small and tested: `GET /api/health` answers
`{ "app": "vanilla-press", "version": "<package.json version>" }`, with no
database or git work, so probing it is cheap. `VP_NO_OPEN=1`, `--port` and the
"running at" line already exist. `vp app` from the terminal behaves as before.

## Testing

- The shell's logic is plain Node modules tested with `node --test` and no
  Electron: reading the login-shell environment, the port check (free, Vanilla
  Press, something else), the readiness poll and its timeout, starting and
  stopping (SIGTERM, a second SIGTERM, then the descendant sweep, with a test
  that a `detached` grandchild is not orphaned), reading the "running at"
  address, the `engines` check, log
  rotation, and the rule for which links leave the window. These tests run in
  `desktop/`. The root suite stays as it is.
- Electron itself gets a written manual smoke checklist run once per change:
  - launch from Finder; build a preview; publish;
  - close the window and confirm it is still reachable; Cmd+Q and confirm no
    `node`, `npm` or `cook` processes are left (`pgrep`);
  - start from a terminal first, then open the app (attached);
  - kill the server and confirm the stopped page and Restart;
  - log out and back in (starts hidden).

## Left to the builder

- Electron version (current stable) and packager (`@electron/packager` or
  `electron-builder`; plain packaging, no installer).
- The app icon (a simple placeholder is fine) and the menu-bar template icon.
- How the shell records the source folder at package time.
- The look of the Starting and Stopped pages (plain, matching the editor's
  colours is enough).
