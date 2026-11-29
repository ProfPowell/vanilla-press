# Vanilla Press Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `Vanilla Press.app` for the owner's Mac. It runs Vanilla Press from `~/src/vanilla-press` as a supervised child process and shows it in a window and in the menu bar.

**Architecture:** The new folder `desktop/` has its own `package.json`. Plain Node modules under `desktop/lib/` hold all the logic, so `node --test` can test them without Electron:
- reading the login shell's environment;
- the port probe;
- starting, waiting for, and stopping the server;
- the log;
- the link rule;
- the window state.

`desktop/main.js` is the thin Electron layer: window, menus, tray, lifetime. Vanilla Press itself gains only `GET /api/health`.

**Tech Stack:** Node ≥22, ES modules, `node:test`, Electron (current stable, exact version pinned), `@electron/packager`.

**Spec:** `docs/superpowers/specs/2026-11-29-desktop-app-design.md` (owner-approved 2026-11-29, commit a87145e).

## Global Constraints

- **Root of the repo:**
  - Electron is never added to the root `package.json`.
  - The root `npm test` never loads `desktop/`, because its glob is `test/**/*.test.js`.
  - `desktop/` has its own `package.json`, `node_modules` and `npm test` (`node --test test/*.test.js`).
- **ES modules everywhere**, with one exception: the Electron preload is `desktop/preload.cjs`, because sandboxed preloads must be CommonJS.
- **The shell contains no Vanilla Press code.** It starts `node bin/vp.js app --port 3017` in the source folder with `VP_NO_OPEN=1`, in its own process group (`detached: true`).
- **Port:** 3017, overridable by `VP_DESKTOP_PORT` (development and tests only). The real address comes from the server's stdout line `Vanilla Press is running at <url>`.
- **Readiness:**
  - poll `<url>/api/health` and treat it as ready when it answers `{ "app": "vanilla-press" }`;
  - time out after 30 000 ms;
  - an exit before ready fails at once.
- **Stopping:**
  - SIGTERM, then wait up to 15 000 ms;
  - then a second SIGTERM and wait 3 000 ms;
  - then the last resort: list every descendant (`pgrep -P`, recursively) *before* killing, then SIGKILL the server's group and each descendant's group.
- **Log:**
  - path `~/Library/Logs/Vanilla Press/vanilla-press.log`, with the folder created if missing;
  - appended to, never truncated on start;
  - rotated at 5 × 1024 × 1024 bytes to `vanilla-press.log.1`, keeping one old copy;
  - the stopped page shows the last 40 lines.
- **Login-shell environment:**
  - run `$SHELL -ilc` (or `/bin/zsh` when `SHELL` is unset);
  - print the environment between the markers `__VP_ENV_START__` and `__VP_ENV_END__`, NUL-separated (`env -0`);
  - time out after 10 000 ms.
- **Node check:** the found `node` must satisfy the `engines.node` of Vanilla Press's `package.json`, which today is `>=22.0.0`. Only `>=X.Y.Z` ranges are understood. Any other form passes, with a warning in the log.
- **Tray menu labels, exactly:**
  - `Open Vanilla Press`
  - `Open in Browser`
  - `Restart Vanilla Press` (hidden when attached)
  - `Show Log`
  - `Start at Login` (checkbox, on by default)
  - `Quit Vanilla Press`
- **Tray notes, exactly:**
  - attached: `Attached to a Vanilla Press started elsewhere`;
  - a different port: `Running on port N, not 3017`.
- **Window state:** saved in `~/.config/vanilla-press/desktop-window.json`, or under `VP_CONFIG_DIR` when that is set.
- **Source folder:**
  - recorded at package time in `source.json` inside the app's resources as `{ "sourceDir": "<abs path>" }`;
  - the env var `VP_SOURCE` overrides it.
- **Install location:** `~/Applications/Vanilla Press.app`. The env var `VP_APP_DIR` overrides the folder, for tests.
- **Never touch the owner's uncommitted `CLAUDE.md`.** Stage files by name only. No push without the owner's OK.
- **Leave the owner's processes alone:** never stop anything on 3017, 3018 or 4180 that the tests did not start. Tests use port 0 or a free port.

## Review Focus

1. **A noisy login shell:** oh-my-zsh banners, `nvm` notices and `echo`s in `.zshrc` print to stdout. The environment must still parse, because the markers bound it. The test is in Task 2.
2. **Vanilla Press fails at once,** for example a syntax error after a `git pull`. The app shows the stopped page within a second or two, not after a 30-second "Starting…". The test is in Task 3.
3. **Quit during a site build:** a detached `npm`/`cook` grandchild must not survive. The test is in Task 4.
4. **The server is killed from outside,** in Activity Monitor or by an OOM kill. The app notices and shows the stopped state. The test is in Task 3.
5. **Vanilla Press already running from a terminal:**
   - the app attaches and never kills it;
   - something else on 3017 gives a clear error.

   The tests are in Task 3 (the probe) and Task 5 (`decideStart`).

---

### Task 1: `GET /api/health` in Vanilla Press

**Files:**
- Modify: `src/app/server.js` (register the route next to `/api/sites`, ~line 421)
- Test: `test/app/health.test.js` (new)

**Interfaces:**
- Produces: `GET /api/health` → 200 `{ "app": "vanilla-press", "version": "<root package.json version>" }`. It does no database, git or site work.

- [ ] **Step 1: Write the failing test.** Start `startApp({ port: 0, env: { VP_CONFIG_DIR: <tmp> } })`, the same pattern as `test/app/catalog-routes.test.js:36`. Then:
  - `GET <app.url>/api/health` → status 200, body deep-equals `{ app: 'vanilla-press', version: <version read from package.json> }`, content type JSON;
  - a second test: with no sites registered, it still answers 200, which proves it needs no site;
  - `app.shutdown()` in `after`.
- [ ] **Step 2:** `node --test test/app/health.test.js` → FAIL with 404.
- [ ] **Step 3:** Implement with `app.add('GET', '/api/health', …)`. Read the version once at module load.
- [ ] **Step 4:** Run `node --test test/app/health.test.js` and expect PASS. Then run `npm test` and expect it green, apart from the known flaky `test/app/publish.test.js`; note any flake by name in the report.
- [ ] **Step 5:** Commit: `git add src/app/server.js test/app/health.test.js && git commit -m "feat(app): GET /api/health identifies Vanilla Press"`.

### Task 2: `desktop/` package and the login-shell environment

**Files:**
- Create: `desktop/package.json`:
  - `"name": "vanilla-press-desktop"`, `"private": true`, `"type": "module"`, `"main": "main.js"`;
  - script `"test": "node --test test/*.test.js"`.
- Create: `desktop/lib/shell-env.js`, `desktop/test/shell-env.test.js`, `desktop/.gitignore` (`node_modules/`, `out/`).

**Interfaces:**
- Produces:
  - `parseEnvOutput(stdout: string) → Record<string,string>`: the text between the markers, split on NUL, each entry split at its first `=`. It throws `Error('login shell printed no environment')` when the markers are missing.
  - `readLoginShellEnv({ shell = process.env.SHELL || '/bin/zsh', run = execFile, timeoutMs = 10000 } = {}) → Promise<Record<string,string>>`. It runs `[shell, ['-ilc', "printf '__VP_ENV_START__'; env -0; printf '__VP_ENV_END__'"]]`.
  - `findNode(env) → Promise<{ path: string, version: string }>`: it runs `node --version` with that env's `PATH`. It rejects with `Error('node was not found on your login shell\'s PATH')`.
  - `satisfiesEngines(version: string, range: string) → { ok: boolean, warning?: string }`.

- [ ] **Step 1: Write the failing tests.**
  - `parseEnvOutput` handles banner noise before and after the markers (`'Welcome to oh-my-zsh\n__VP_ENV_START__PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/x\0A=b=c\0__VP_ENV_END__\nnvm: done'`) → `{ PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/x', A: 'b=c' }`.
  - It throws on output with no markers.
  - `readLoginShellEnv` with the real `/bin/sh` returns an object with a non-empty `PATH`.
  - A stub `run` that never calls back rejects after `timeoutMs: 50`.
  - `satisfiesEngines`:
    - `('v25.4.0','>=22.0.0')` → ok;
    - `('v20.11.1','>=22.0.0')` → not ok;
    - `('v22.0.0','>=22.0.0')` → ok;
    - `('v25.4.0','^22 || ^24')` → ok, with a warning.
  - `findNode(process.env)` resolves with a version that starts with `v`.
  - `findNode({ PATH: '/nonexistent' })` rejects with the message above.
- [ ] **Step 2:** `cd desktop && npm test` → FAIL (module missing).
- [ ] **Step 3:** Implement `desktop/lib/shell-env.js`. Use no npm dependencies; the semver check is a hand-written `>=X.Y.Z` comparison.
- [ ] **Step 4:** `cd desktop && npm test` → PASS. The root `npm test` is unaffected.
- [ ] **Step 5:** Commit `desktop/package.json desktop/.gitignore desktop/lib/shell-env.js desktop/test/shell-env.test.js` with the message `feat(desktop): read the login shell's environment and check node`.

### Task 3: Probe, start, log and readiness

**Files:**
- Create: `desktop/lib/log.js`, `desktop/lib/server.js`, `desktop/test/log.test.js`, `desktop/test/server-start.test.js`.
- Test fixtures in `desktop/test/fixtures/`:
  - `fake-vp.mjs`: it serves `/api/health`, prints `Vanilla Press is running at http://127.0.0.1:<port>`, and stays up until SIGTERM. Its behavior is chosen by env: `FAKE_EXIT=1` exits at once with code 1 after printing `SyntaxError: boom`; `FAKE_HEALTH=other` answers `{}`.

**Interfaces:**
- Produces:
  - `openLog(path, { maxBytes = 5 * 1024 * 1024 } = {}) → { stream: Writable, path }`. It creates the folder, rotates to `path + '.1'` when the file is already ≥ maxBytes, and appends.
  - `tailLines(path, n = 40) → string`.
  - `probePort(port, { fetch = globalThis.fetch, host = '127.0.0.1' } = {}) → Promise<'free'|'vanilla-press'|'other'>`. A connection error means `'free'`. A health body with `app === 'vanilla-press'` means `'vanilla-press'`. Anything else that answers means `'other'`.
  - `startServer({ sourceDir, port = 3017, env, logPath, entry = 'bin/vp.js', nodePath = 'node' }) → { child, url: Promise<string>, exited: Promise<{ code, signal }> }`:
    - it spawns `[nodePath, [entry, 'app', '--port', String(port)]]` with `{ cwd: sourceDir, env: { ...env, VP_NO_OPEN: '1' }, detached: true }`;
    - it writes stdout and stderr to the log;
    - `url` resolves from the first `Vanilla Press is running at (\S+)` line, and rejects if the process exits first;
    - tests pass `entry` pointing at the fixture.
  - `waitReady(url, { timeoutMs = 30000, intervalMs = 200, fetch, exited }) → Promise<void>`. It resolves when `/api/health` says `vanilla-press`. It rejects on timeout, or as soon as `exited` settles.

- [ ] **Step 1: Write the failing tests.**
  - log:
    - a 6 MB file opened with the default maxBytes is renamed to `.1`, and the new file holds only what was written next;
    - a small file is appended to;
    - a missing folder is created;
    - `tailLines` of 100 lines returns the last 40.
  - probe:
    - an unused port gives `'free'`;
    - the fixture gives `'vanilla-press'`;
    - a plain `http.createServer` answering 404 gives `'other'`.
  - start:
    - the fixture on port 0 resolves `url`, and `waitReady` resolves;
    - `FAKE_EXIT=1`: `url` rejects in under 2 000 ms, and the log contains `SyntaxError: boom` (Review Focus 2);
    - `FAKE_HEALTH=other` with `timeoutMs: 500` makes `waitReady` reject;
    - SIGKILL to `-child.pid` from the test makes `exited` resolve with signal `SIGKILL` (Review Focus 4);
    - the child gets `VP_NO_OPEN === '1'` (the fixture echoes it on request).
- [ ] **Step 2:** `cd desktop && npm test` → FAIL.
- [ ] **Step 3:** Implement `desktop/lib/log.js` and `desktop/lib/server.js`.
- [ ] **Step 4:** `cd desktop && npm test` → PASS. No fixture process is left behind: run `pgrep -f fake-vp.mjs` after the suite and expect no output.
- [ ] **Step 5:** Commit the five files plus the fixtures with the message `feat(desktop): start Vanilla Press, log it, wait until ready`.

### Task 4: Stopping with no orphans

**Files:**
- Create: `desktop/lib/stop.js`, `desktop/test/stop.test.js`.
- Test fixtures in `desktop/test/fixtures/`:
  - `stubborn.mjs`: it spawns `grandchild.mjs` with `detached: true`, prints the grandchild's pid, and ignores the first SIGTERM unless `STUBBORN=0`;
  - `grandchild.mjs`: it sleeps forever.

**Interfaces:**
- Consumes: the `{ child, exited }` handle from Task 3's `startServer`.
- Produces:
  - `descendants(pid, { pgrep = runPgrep } = {}) → Promise<number[]>`. It calls `pgrep -P` recursively, breadth-first, and includes grandchildren.
  - `stopServer(handle, { graceMs = 15000, secondMs = 3000, kill = process.kill } = {}) → Promise<'clean'|'second-signal'|'killed'>`:
    - it sends SIGTERM to `handle.child.pid` and waits for `handle.exited`;
    - it then sends a second SIGTERM and waits again;
    - finally it collects `descendants` first, SIGKILLs `-pid`, and SIGKILLs `-d` for each descendant, ignoring ESRCH;
    - an already-exited handle resolves `'clean'` at once.

- [ ] **Step 1: Write the failing tests.**
  - With `STUBBORN=0`, `stopServer` returns `'clean'`.
  - With the stubborn fixture, `graceMs: 300, secondMs: 300`, it returns `'killed'`. Afterwards `process.kill(grandchildPid, 0)` throws ESRCH, so the detached grandchild did not survive (Review Focus 3).
  - With a fixture that exits on the second SIGTERM, it returns `'second-signal'`.
  - `descendants` of a fixture with a grandchild includes both pids.
  - Calling `stopServer` twice in a row is safe; the second call resolves `'clean'`.
- [ ] **Step 2:** `cd desktop && npm test` → FAIL.
- [ ] **Step 3:** Implement `desktop/lib/stop.js`.
- [ ] **Step 4:** `cd desktop && npm test` → PASS. Run `pgrep -f 'stubborn.mjs|grandchild.mjs'` and expect no output.
- [ ] **Step 5:** Commit with the message `feat(desktop): stop Vanilla Press and everything it started`.

### Task 5: The Electron app

**Files:**
- Create:
  - `desktop/lib/links.js`;
  - `desktop/lib/window-state.js`;
  - `desktop/lib/start-decision.js`;
  - `desktop/main.js`;
  - `desktop/preload.cjs`;
  - `desktop/pages/starting.html`;
  - `desktop/pages/stopped.html`;
  - `desktop/assets/trayTemplate.png` and `trayTemplate@2x.png` (simple monochrome template images);
  - `desktop/test/links.test.js`;
  - `desktop/test/window-state.test.js`;
  - `desktop/test/start-decision.test.js`;
  - `desktop/SMOKE.md`.
- Modify: `desktop/package.json`:
  - add `electron` as a devDependency (latest stable, exact version, no `^`);
  - add the script `"start": "electron ."`.

**Interfaces:**
- Consumes: everything from Tasks 2–4.
- Produces:
  - `isAppUrl(url, appOrigin) → boolean`: true only for the same origin as the app, plus `file:` URLs of the shell's own pages. Everything else opens externally.
  - `loadWindowState(env) → { width, height, x?, y? }`: the default is `{ width: 1280, height: 860 }`. An unreadable or corrupt file gives the default.
  - `saveWindowState(state, env) → void`.
  - `decideStart(probeResult, port) → { mode: 'attach'|'start'|'error', message? }`:
    - `'vanilla-press'` → `attach`;
    - `'free'` → `start`;
    - `'other'` → `error`, with the message `Port 3017 is in use by another program.`, where the number is `port`.

**`main.js` behaviour:** follow the spec's sections "Starting Vanilla Press", "The window", "Menu bar and lifetime" and "Stopping" exactly.
- **Single instance:** `requestSingleInstanceLock`. A second launch shows the window.
- **Starting:**
  - read the environment, then check node against the source folder's `package.json` `engines`;
  - probe, then `decideStart`;
  - start, then `waitReady`, then load the url.
- **Errors:** node missing, too old, or port taken by something else each show `stopped.html` with that message, and no Restart button for "port taken".
- **The stopped page** shows the exit code, `tailLines(log, 40)`, a Restart button and a Show Log button, through `preload.cjs`. The preload exposes only `restart()` and `showLog()`.
- **Menus:**
  - the app menu has Edit (`role: 'editMenu'`), View (reload, back, forward, actual size, zoom) and Window;
  - links: `setWindowOpenHandler` and `will-navigate` send non-app URLs to `shell.openExternal` and deny them in the window.
- **Closing the window** hides it and calls `app.dock.hide()`. Showing the window calls `app.dock.show()`.
- **Start at Login** is `app.setLoginItemSettings({ openAtLogin, openAsHidden: true })`, on by default the first time. When started at login (`wasOpenedAtLogin`), no window is shown.
- **Quitting:**
  - `before-quit` runs `stopServer` once, only when the app is managing the server, then quits;
  - when attached, it leaves the server alone;
  - if an attached server stops responding, the app shows the stopped page, and Restart starts a managed one.
- **Different port:** when the url's port is not 3017, the tray shows `Running on port N, not 3017`.

- [ ] **Step 1: Write the failing tests** for `isAppUrl`, `loadWindowState`/`saveWindowState` and `decideStart`.
  - `isAppUrl`:
    - `http://127.0.0.1:3017/editor/` against origin `http://127.0.0.1:3017` → true;
    - `http://127.0.0.1:4100/` → false (the preview opens in the browser);
    - `https://thomasapowell.com/` → false;
    - `http://localhost:3017/` → false (a different origin; the app always uses the 127.0.0.1 url);
    - `file:///…/desktop/pages/stopped.html` → true.
  - Window state:
    - a round trip through a tmp `VP_CONFIG_DIR` keeps the values;
    - a corrupt JSON file gives the defaults.
  - `decideStart`: the three cases, with the exact message.
- [ ] **Step 2:** `cd desktop && npm test` → FAIL.
- [ ] **Step 3:** Implement the three lib modules, then `main.js`, `preload.cjs` and the pages. `cd desktop && npm install` installs Electron into `desktop/node_modules` only.
- [ ] **Step 4:** `cd desktop && npm test` → PASS. Then launch the dev app without the owner's server:
  - run `VP_SOURCE=$PWD/.. npx electron .` only when `probePort(3017)` is `'free'`;
  - otherwise use a temporary `VP_DESKTOP_PORT` override on a free port. `main.js` reads `VP_DESKTOP_PORT`, which defaults to 3017.
  - Confirm the window shows the editor, then Cmd+Q.
  - `pgrep -fl 'bin/vp.js app'` shows nothing the run started.
  - Write `SMOKE.md` with the spec's manual checklist.
- [ ] **Step 5:** Commit the files by name with the message `feat(desktop): Electron window, menus, tray and lifetime`.

### Task 6: Packaging into `~/Applications`

**Files:**
- Create: `desktop/scripts/install-app.js`, `desktop/test/install-app.test.js`, `desktop/assets/icon.icns` (a placeholder is fine).
- Modify: `desktop/package.json`:
  - devDependency `@electron/packager` (exact version);
  - script `"install-app": "node scripts/install-app.js"`;
  - script `"package-dir": "node scripts/install-app.js --out out"`.
- Modify: `desktop/main.js`, to read `source.json` from `process.resourcesPath` when packaged. `VP_SOURCE` wins, and the fallback is `join(__dirname, '..')` in development.
- Modify: `README.md`, adding a short "Mac app" section: how to install it, that code changes apply on Restart, and how to rebuild it after `desktop/` changes.

**Interfaces:**
- Produces:
  - `sourceJson(sourceDir) → string`: JSON of `{ sourceDir }` with an absolute path.
  - `appTarget(env) → string`: `join(env.VP_APP_DIR || join(homedir(), 'Applications'), 'Vanilla Press.app')`.
  - `installApp({ outDir, env }) → Promise<string>`:
    - it packages for darwin and the host arch, with app name `Vanilla Press`, bundle id `com.vanillapress.desktop`, the icon, and `extraResource: [<tmp>/source.json]`;
    - it excludes `test/` and `out/`;
    - it replaces any existing target **only after packaging succeeded**;
    - it returns the target path.

- [ ] **Step 1: Write the failing tests.**
  - `sourceJson('/a/b')` parses to `{ sourceDir: '/a/b' }`.
  - A relative path throws.
  - `appTarget({ VP_APP_DIR: '/tmp/x' })` → `/tmp/x/Vanilla Press.app`.
  - `installApp` with a stub packager that throws leaves an existing target folder untouched.
- [ ] **Step 2:** `cd desktop && npm test` → FAIL.
- [ ] **Step 3:** Implement. The packager is injected (`{ packager }` option) so tests stub it.
- [ ] **Step 4:** `cd desktop && npm test` → PASS. Run `VP_APP_DIR=$TMPDIR/vp-app-test npm run install-app` and check:
  - `$TMPDIR/vp-app-test/Vanilla Press.app/Contents/Resources/source.json` names the repo;
  - then remove that temporary folder.
  - Do **not** install into the real `~/Applications`. That happens in the release step with the owner.
- [ ] **Step 5:** Commit by name with the message `feat(desktop): package the app into ~/Applications`.

### Task 7: Release (owner present)

- [ ] Merge `feat/desktop` into `main` in `~/src/vanilla-press`, staging nothing else. The owner's `CLAUDE.md` stays modified and uncommitted.
- [ ] Run `cd ~/src/vanilla-press/desktop && npm install && npm run install-app`. This installs to `~/Applications/Vanilla Press.app`.
- [ ] The owner stops any terminal Vanilla Press, or leaves it running to try attach, then opens the app from Finder.
- [ ] Run through `desktop/SMOKE.md` together.
- [ ] Push, with the owner's OK.
