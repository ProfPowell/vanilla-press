// The Vanilla Press Mac app: a window, a menu-bar icon and supervision of
// `node bin/vp.js app`, which runs as a child process with the owner's Node.
import { app, BrowserWindow, Menu, Tray, shell, ipcMain, powerMonitor } from 'electron';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readLoginShellEnv, findNode, satisfiesEngines } from './lib/shell-env.js';
import { tailLines } from './lib/log.js';
import { probePort, startServer, waitReady } from './lib/server.js';
import { stopServer, isStopping } from './lib/stop.js';
import { shouldShowOnReopen } from './lib/reopen.js';
import { isAppUrl } from './lib/links.js';
import { loadWindowState, saveWindowState } from './lib/window-state.js';
import { decideStart } from './lib/start-decision.js';
import { resolveSourceDir } from './lib/source-dir.js';
import * as loginAgent from './lib/login-agent.js';

const HERE = import.meta.dirname;
const HOME_PORT = 3017;
const PORT = Number(process.env.VP_DESKTOP_PORT) || HOME_PORT;
const LOG_DIR = process.env.VP_DESKTOP_LOG_DIR || join(homedir(), 'Library', 'Logs', 'Vanilla Press');
const LOG_PATH = join(LOG_DIR, 'vanilla-press.log');
const SMOKE = process.env.VP_DESKTOP_SMOKE === '1';
const WATCH_MS = 5000;

// Dev runs keep Chromium's profile (and the single-instance lock) out of the real app's.
if (!app.isPackaged && process.env.VP_CONFIG_DIR) {
  app.setPath('userData', join(process.env.VP_CONFIG_DIR, 'desktop-electron'));
}

let win = null;
let tray = null;
let quitting = false;
let systemQuit = false; // logout or shutdown: never hold it up
let stopDone = false;
let smokeCode = 0;
let gen = 0; // bumps on every (re)start; stale exits and timers check it
let watchTimer = null;

// mode: 'starting' | 'running' | 'attached' | 'stopped' | 'error'
// retiring: a handle Restart is still stopping, so Quit can finish that stop too.
const state = { sourceDir: null, mode: 'starting', url: null, handle: null, retiring: null, env: null, nodePath: null };

// Resolved once by prepare(); a packaged app with a bad source.json never gets one.
function sourceDir() { return state.sourceDir; }

function note(msg) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(LOG_PATH, `[desktop] ${msg}\n`);
  } catch { /* logging never crashes the shell */ }
}

function smoke(ok, detail) {
  if (!SMOKE || smoke.done) return;
  smoke.done = true;
  note(`smoke: window visible=${!!win?.isVisible()}`);
  process.stdout.write(`SMOKE ${ok ? 'ok' : 'fail'} ${detail}\n`);
  smokeCode = ok ? 0 : 1;
  app.quit();
}

// Fire-and-forget work: an unexpected error shows the stopped page, never an unhandled rejection.
function safely(promise) {
  promise.catch((e) => {
    note(`unexpected error: ${e?.stack || e}`);
    if (quitting) return;
    state.mode = 'stopped';
    showStopped({ detail: `Unexpected error: ${e?.message || e}` }).catch(() => {});
  });
}

// ---- pages ---------------------------------------------------------------

const appOrigin = () => { try { return new URL(state.url).origin; } catch { return null; } };

function load(promise) {
  return promise.then(() => true, () => false); // a newer load replaced this one
}

function showStarting() {
  if (win) load(win.loadFile(join(HERE, 'pages', 'starting.html')));
}

async function showEditor(url) {
  state.url = url;
  refreshTray();
  if (win && await load(win.loadURL(url))) smoke(true, url);
}

async function showStopped({ title = 'Vanilla Press stopped', detail = '', exit = '', restart = true, log = true }) {
  refreshTray();
  if (!win) return smoke(false, `${title} ${detail}`.trim());
  const query = { title, detail, exit, log: log ? tailLines(LOG_PATH, 40) : '', restart: restart ? '1' : '' };
  await load(win.loadFile(join(HERE, 'pages', 'stopped.html'), { query }));
  smoke(false, [title, detail, exit].filter(Boolean).join(' — '));
}

const exitText = ({ code, signal }) => (signal ? `Stopped by signal ${signal}.` : `Exit code ${code}.`);

// ---- starting ------------------------------------------------------------

// The login-shell env and node, read once; re-read only after a failure.
async function prepare() {
  if (state.env) return true;
  let env, node;
  try {
    env = await readLoginShellEnv();
  } catch (e) {
    note(`login shell: ${e.message}`);
    await showStopped({ title: 'Vanilla Press could not start', detail: `Could not read your login shell's environment: ${e.message}`, log: false });
    return false;
  }
  try {
    node = await findNode(env);
  } catch (e) {
    note(e.message);
    await showStopped({ title: 'Vanilla Press could not start', detail: `${e.message}. Install Node, then Restart.`, log: false });
    return false;
  }
  try {
    state.sourceDir = resolveSourceDir({ env: process.env, isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, devDir: HERE });
  } catch (e) {
    note(e.message);
    await showStopped({ title: 'Vanilla Press could not start', detail: e.message, restart: false, log: false });
    return false;
  }
  let range;
  try {
    range = JSON.parse(readFileSync(join(sourceDir(), 'package.json'), 'utf8')).engines?.node;
  } catch (e) {
    note(`source folder: ${e.message}`);
    await showStopped({ title: 'Vanilla Press could not start', detail: `No Vanilla Press found in ${sourceDir()}: ${e.message}`, log: false });
    return false;
  }
  if (range) {
    const check = satisfiesEngines(node.version, range);
    if (check.warning) note(check.warning);
    if (!check.ok) {
      note(`node ${node.version} at ${node.path} does not satisfy ${range}`);
      await showStopped({
        title: 'Vanilla Press could not start',
        detail: `The node on your login shell's PATH (${node.version}, ${node.path}) is older than Vanilla Press needs (${range}).`,
        log: false,
      });
      return false;
    }
  } else {
    note('package.json has no engines.node; node version not checked');
  }
  state.env = env;
  state.nodePath = node.path;
  return true;
}

async function boot() {
  const my = ++gen;
  stopWatch();
  state.mode = 'starting';
  state.url = null;
  refreshTray();
  showStarting();
  if (!(await prepare()) || my !== gen) {
    if (my === gen) { state.mode = 'stopped'; refreshTray(); }
    return;
  }
  const decision = decideStart(await probePort(PORT), PORT);
  if (my !== gen) return;
  if (decision.mode === 'error') {
    state.mode = 'error';
    note(decision.message);
    return showStopped({ title: 'Vanilla Press could not start', detail: decision.message, restart: false, log: false });
  }
  if (decision.mode === 'attach') {
    state.mode = 'attached';
    note(`attached to the Vanilla Press already on port ${PORT}`);
    startWatch(my);
    return showEditor(`http://127.0.0.1:${PORT}`);
  }
  await startManaged(my);
}

async function startManaged(my) {
  const env = { ...state.env };
  if (process.env.VP_CONFIG_DIR) env.VP_CONFIG_DIR = process.env.VP_CONFIG_DIR;
  if (quitting || my !== gen) return; // never spawn after Quit began
  let handle;
  try {
    handle = startServer({ sourceDir: sourceDir(), port: PORT, env, logPath: LOG_PATH, nodePath: state.nodePath });
  } catch (e) {
    note(`could not start: ${e.message}`);
    state.mode = 'stopped';
    return showStopped({ detail: `Could not start Vanilla Press: ${e.message}` });
  }
  state.handle = handle;
  handle.exited.then((r) => {
    note(`Vanilla Press exited (${r.signal || `code ${r.code}`})`);
    if (quitting || my !== gen) return;
    state.mode = 'stopped';
    showStopped({ detail: 'Vanilla Press stopped unexpectedly.', exit: exitText(r) });
  });
  try {
    const url = await handle.url;
    await waitReady(url, { exited: handle.exited });
    if (my !== gen || quitting) return;
    state.mode = 'running';
    await showEditor(url);
  } catch (e) {
    if (my !== gen || quitting) return;
    note(e.message);
    if (handle.child.exitCode === null && handle.child.signalCode === null) {
      // Timed out but still running: stop it so Restart starts clean.
      gen++; // the exit this causes is not "unexpected"
      await stopServer(handle, { onWarning: note });
      state.mode = 'stopped';
      return showStopped({ detail: e.message });
    }
    // It exited: the exited handler shows the stopped page with the exit code.
  }
}

// Attached: notice when the Vanilla Press started elsewhere goes away.
function startWatch(my) {
  let misses = 0;
  const tick = async () => {
    const port = Number(new URL(state.url || `http://127.0.0.1:${PORT}`).port);
    const r = await probePort(port);
    if (my !== gen || state.mode !== 'attached') return;
    misses = r === 'vanilla-press' ? 0 : misses + 1;
    if (misses >= 2) {
      state.mode = 'stopped';
      note('the attached Vanilla Press stopped responding');
      return showStopped({ detail: 'The Vanilla Press started elsewhere stopped responding.', log: false });
    }
    watchTimer = setTimeout(() => safely(tick()), WATCH_MS);
  };
  watchTimer = setTimeout(() => safely(tick()), WATCH_MS);
}

function stopWatch() {
  clearTimeout(watchTimer);
  watchTimer = null;
}

async function restart() {
  if (quitting) return;
  const old = state.handle;
  state.handle = null;
  gen++; // the old server's exit is expected
  state.mode = 'starting';
  showStarting();
  if (old) {
    state.retiring = old;
    await stopServer(old, { onWarning: note });
    state.retiring = null;
  }
  if (!quitting) safely(boot());
}

function showLog() {
  execFile('/usr/bin/open', ['-a', 'Console', LOG_PATH], (err) => {
    if (err) shell.openPath(LOG_PATH);
  });
}

// ---- window --------------------------------------------------------------

function saveBounds() {
  if (!win || win.isDestroyed()) return;
  try { saveWindowState(win.getNormalBounds(), process.env); } catch (e) { note(`window state: ${e.message}`); }
}

function createWindow({ show }) {
  win = new BrowserWindow({
    ...loadWindowState(process.env),
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: 'Vanilla Press',
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (show) win.once('ready-to-show', () => win.show());
  let t;
  const later = () => { clearTimeout(t); t = setTimeout(saveBounds, 500); };
  win.on('resize', later);
  win.on('move', later);
  win.on('close', (e) => {
    saveBounds();
    if (quitting) return;
    e.preventDefault(); // closing keeps the server running
    win.hide();
    app.dock?.hide();
  });
  win.on('closed', () => { win = null; });
}

function showWindow() {
  app.dock?.show();
  if (!win) createWindow({ show: true });
  win.show();
  win.focus();
}

// Every webContents (the window and any it opens): non-app urls leave for the browser.
function guardLinks(contents) {
  const external = (url) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
  };
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url, appOrigin())) return { action: 'allow' };
    external(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, legacyUrl) => {
    const url = e.url ?? legacyUrl;
    if (isAppUrl(url, appOrigin())) return;
    e.preventDefault();
    external(url);
  });
  contents.on('will-redirect', (e) => {
    if (!e.isMainFrame || isAppUrl(e.url, appOrigin())) return;
    e.preventDefault();
    if (/^https?:/i.test(e.url)) shell.openExternal(e.url);
  });
}

function appMenu() {
  const nav = (dir) => () => {
    const h = BrowserWindow.getFocusedWindow()?.webContents.navigationHistory;
    if (dir < 0 ? h?.canGoBack() : h?.canGoForward()) dir < 0 ? h.goBack() : h.goForward();
  };
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: nav(-1) },
        { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: nav(1) },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

// ---- menu bar ------------------------------------------------------------

const LOGIN_MARK = () => join(app.getPath('userData'), 'login-item.json');

// A user LaunchAgent that runs `open -a <app> --args --hidden` at login.
// A dev Electron binary never becomes a login item.
function setStartAtLogin(on) {
  const bundle = loginAgent.appBundlePath(process.execPath);
  if (!app.isPackaged || !bundle) return;
  try { on ? loginAgent.enable(bundle) : loginAgent.disable(); } catch (e) { note(`start at login: ${e.message}`); }
}

function firstRunLoginItem() {
  if (!app.isPackaged || existsSync(LOGIN_MARK())) return;
  setStartAtLogin(true); // on by default, the first time only
  try { writeFileSync(LOGIN_MARK(), JSON.stringify({ initialized: true }) + '\n'); } catch (e) { note(e.message); }
}

function refreshTray() {
  if (!tray) return;
  const notes = [];
  if (state.mode === 'attached') notes.push('Attached to a Vanilla Press started elsewhere');
  if (state.mode === 'starting') notes.push('Starting…');
  if (state.mode === 'stopped' || state.mode === 'error') notes.push('Vanilla Press stopped');
  const port = state.url ? Number(new URL(state.url).port) : null;
  if (port && port !== HOME_PORT && (state.mode === 'running' || state.mode === 'attached')) {
    notes.push(`Running on port ${port}, not ${HOME_PORT}`);
  }
  const live = state.mode === 'running' || state.mode === 'attached';
  tray.setToolTip(['Vanilla Press', ...notes].join(' — '));
  tray.setContextMenu(Menu.buildFromTemplate([
    ...notes.map((label) => ({ label, enabled: false })),
    ...(notes.length ? [{ type: 'separator' }] : []),
    { label: 'Open Vanilla Press', click: showWindow },
    { label: 'Open in Browser', enabled: live && !!state.url, click: () => shell.openExternal(state.url) },
    { label: 'Restart Vanilla Press', visible: state.mode !== 'attached', click: () => safely(restart()) },
    { label: 'Show Log', click: showLog },
    {
      label: 'Start at Login',
      type: 'checkbox',
      enabled: app.isPackaged,
      checked: app.isPackaged && loginAgent.isEnabled(),
      click: (item) => { setStartAtLogin(item.checked); refreshTray(); },
    },
    { type: 'separator' },
    { label: 'Quit Vanilla Press', click: () => app.quit() },
  ]));
}

// ---- lifetime ------------------------------------------------------------

const launchedHidden = process.argv.includes('--hidden'); // the login agent passes it
const launchedAt = Date.now();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const onReopen = () => {
    if (shouldShowOnReopen({ launchedHidden, launchedAt, now: Date.now() })) showWindow();
  };
  app.on('second-instance', onReopen);
  app.on('activate', onReopen);
  app.on('window-all-closed', () => { /* stay in the menu bar */ });
  app.on('web-contents-created', (_e, contents) => guardLinks(contents));

  ipcMain.on('vp:restart', (e) => { if (isAppUrl(e.senderFrame?.url, null)) safely(restart()); });
  ipcMain.on('vp:show-log', (e) => { if (isAppUrl(e.senderFrame?.url, null)) showLog(); });

  let stopping = null;
  app.on('before-quit', (e) => {
    quitting = true;
    stopWatch();
    saveBounds();
    const handles = [state.handle, state.retiring].filter(Boolean);
    if (systemQuit) return; // logout/shutdown: the server already has its SIGTERM
    if (stopDone || !handles.length) return; // attached or never started: leave it alone
    e.preventDefault();
    if (stopping) return; // stopServer runs once
    stopping = Promise.all(handles.map((h) => stopServer(h, { onWarning: note })
      .then((r) => note(`stopped Vanilla Press (${r})`), (err) => note(`stop failed: ${err.message}`))))
      .finally(() => { stopDone = true; app.quit(); });
  });

  app.on('will-quit', (e) => {
    if (SMOKE) { e.preventDefault(); app.exit(smokeCode); }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(appMenu());
    tray = new Tray(join(HERE, 'assets', 'trayTemplate.png'));
    firstRunLoginItem();
    // Logout or shutdown: holding before-quit would make macOS cancel it. Send the
    // first SIGTERM straight away (stopServer would pgrep first, and the app may be
    // gone by then); `vp app` is detached and shuts down gracefully on its own.
    powerMonitor.on('shutdown', () => {
      systemQuit = true;
      quitting = true;
      stopWatch();
      for (const h of [state.handle, state.retiring].filter(Boolean)) {
        if (h.child.exitCode !== null || h.child.signalCode !== null) continue;
        // A second signal makes `vp app` exit before it flushes backups.
        if (isStopping(h)) { note('logout/shutdown: stop already in progress'); continue; }
        try { process.kill(h.child.pid, 'SIGTERM'); note('logout/shutdown: sent SIGTERM'); } catch { /* gone */ }
      }
    });
    if (launchedHidden) app.dock?.hide();
    createWindow({ show: !launchedHidden });
    refreshTray();
    if (SMOKE) setTimeout(() => smoke(false, 'timed out after 60 s'), 60000).unref?.();
    safely(boot());
  });
}
