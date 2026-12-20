// The Bluesky account VP posts from: the app password and handle saved on the Services
// screen, held to the one account the site archives (config/social.json).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceKey, readServices } from '../services/store.js';
import { createBlueskyClient, resolveBlueskyHandle, BlueskyError } from './client.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function socialAccounts(siteDir) {
  const file = join(siteDir, 'config', 'social.json');
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return isObj(raw) && Array.isArray(raw.accounts) ? raw.accounts.filter(isObj) : [];
  } catch {
    return [];
  }
}

/**
 * The `did` of the site's Bluesky account marked to archive, or null.
 * @param {string} siteDir
 * @returns {string|null}
 */
export function archivedBlueskyDid(siteDir) {
  const found = socialAccounts(siteDir).find((a) => a.service === 'bluesky' && a.archive === true);
  return found && typeof found.did === 'string' && found.did ? found.did : null;
}

/** Whether the site marks a Bluesky account to archive at all (even without a DID yet). */
export function hasArchivedBluesky(siteDir) {
  return socialAccounts(siteDir).some((a) => a.service === 'bluesky' && a.archive === true);
}

/**
 * The saved handle and app password, or null when either is missing.
 * @param {NodeJS.ProcessEnv} env
 */
export function blueskyCredentials(env = process.env) {
  const key = serviceKey('bluesky', env);
  if (!key) return null;
  const [handle = '', appPassword = ''] = key.split('\n').map((p) => p.trim());
  // Invisible bidi marks sneak in on a paste; handles are case-insensitive; a trailing dot is a typo.
  const clean = handle.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim()
    .replace(/^@/, '').trim().replace(/\.+$/, '').toLowerCase();
  return clean && appPassword ? { handle: clean, appPassword } : null;
}

/** Whether Bluesky is switched on on the Services screen (on unless switched off). */
export function blueskyEnabled(env = process.env) {
  return readServices(env).bluesky?.enabled !== false;
}

export const ADD_KEY_FIRST = 'Add your Bluesky handle and app password first.';
export const TURNED_OFF = 'Turn Bluesky on in Services first.';
export const MARK_FIRST = 'Mark your Bluesky account to archive in Social settings first.';
export const SAVE_ID_FIRST = "Save your Bluesky account's ID in Social settings first.";
const DIFFERENT = 'your site archives a different Bluesky account.';

/** Sign in with the saved key (no site check). Uses the stand-in addresses when env sets them. */
export async function signInBluesky({ env = process.env, fetch = globalThis.fetch } = {}) {
  const creds = blueskyCredentials(env);
  if (!creds) throw new BlueskyError('Other', ADD_KEY_FIRST);
  return createBlueskyClient({
    ...creds,
    fetch,
    ...(env.VP_BLUESKY_PLC_URL ? { plcUrl: env.VP_BLUESKY_PLC_URL } : {}),
    ...(env.VP_BLUESKY_APPVIEW_URL ? { appViewUrl: env.VP_BLUESKY_APPVIEW_URL } : {}),
  });
}

/**
 * Sign in with the saved key and confirm it is the account the site archives.
 * @param {{ env?: NodeJS.ProcessEnv, siteDir: string, fetch?: typeof fetch }} opts
 * @throws {BlueskyError}
 */
export async function openBlueskyClient({ env = process.env, siteDir, fetch = globalThis.fetch } = {}) {
  const notReady = blueskyNotReady(env, siteDir);
  if (notReady) throw notReady;
  const client = await signInBluesky({ env, fetch });
  if (client.did !== archivedBlueskyDid(siteDir)) {
    throw new BlueskyError('Other', `This app password is for ${client.handle}, but ${DIFFERENT}`);
  }
  return client;
}

/** Why VP can't post from the site's Bluesky account right now (no network), or null. */
function blueskyNotReady(env, siteDir) {
  if (!blueskyCredentials(env)) return new BlueskyError('Other', ADD_KEY_FIRST);
  if (!blueskyEnabled(env)) return new BlueskyError('Other', TURNED_OFF);
  if (!hasArchivedBluesky(siteDir)) return new BlueskyError('Other', MARK_FIRST);
  if (!archivedBlueskyDid(siteDir)) return new BlueskyError('Other', SAVE_ID_FIRST);
  return null;
}

const METHODS = ['createRecord', 'getRecord', 'putRecord', 'deleteRecord', 'uploadBlob'];

/**
 * A site's Bluesky account for the life of the server: one signed-in client,
 * reused (its session renews itself), so sends don't sign in each time (Bluesky
 * allows few sign-ins). It signs in again when the key, the switch or the
 * site's account changes, and once when a call is refused because the session
 * ended and could not be renewed. Handles are looked up without signing in.
 * @param {{ env?: NodeJS.ProcessEnv, siteDir: string, fetch?: typeof fetch,
 *   open?: (opts: { env: NodeJS.ProcessEnv, siteDir: string, fetch: typeof fetch }) => Promise<import('./client.js').BlueskyClient> }} opts
 * @returns {{ openClient: () => Promise<import('./client.js').BlueskyClient>, resolveHandle: (handle: string) => Promise<string|null> }}
 */
export function blueskyAccount({ env = process.env, siteDir, fetch = globalThis.fetch, open = openBlueskyClient }) {
  /** @type {{ key: string, promise: Promise<any> }|null} */
  let current = null;
  /** wrapped client -> the client it wraps */
  const raw = new WeakMap();

  const keyNow = () => {
    const creds = blueskyCredentials(env);
    return JSON.stringify([creds && creds.handle, creds && creds.appPassword, archivedBlueskyDid(siteDir)]);
  };

  /** The signed-in client, wrapped so a call refused for an ended session signs in again and retries once. */
  function signIn(key) {
    const entry = { key, promise: null };
    entry.promise = open({ env, siteDir, fetch }).then((client) => wrap(client, entry), (err) => {
      if (current === entry) current = null; // a failed sign-in is not kept
      throw err;
    });
    current = entry;
    return entry.promise;
  }

  function wrap(client, entry) {
    const wrapped = { ...client };
    raw.set(wrapped, client);
    for (const name of METHODS) {
      if (typeof client[name] !== 'function') continue;
      wrapped[name] = async (...args) => {
        try {
          return await client[name](...args);
        } catch (err) {
          if (!(err instanceof BlueskyError) || err.code !== 'AuthFailed') throw err;
          if (current === entry) current = null;
          // Once, on the new sign-in's own client: a second refusal goes to the caller.
          const fresh = raw.get(await openClient());
          return fresh[name](...args);
        }
      };
    }
    return wrapped;
  }

  async function openClient() {
    const notReady = blueskyNotReady(env, siteDir);
    if (notReady) throw notReady;
    const key = keyNow();
    if (current && current.key === key) return current.promise;
    return signIn(key);
  }

  /** A handle's DID, or null; refuses (no lookup) when Bluesky isn't set up and on. */
  async function resolveHandle(handle) {
    if (!blueskyCredentials(env)) throw new BlueskyError('Other', ADD_KEY_FIRST);
    if (!blueskyEnabled(env)) throw new BlueskyError('Other', TURNED_OFF);
    return resolveBlueskyHandle(handle, { fetch, ...(env.VP_BLUESKY_APPVIEW_URL ? { appViewUrl: env.VP_BLUESKY_APPVIEW_URL } : {}) });
  }

  return { openClient, resolveHandle };
}

/** The plain-words message for a failed sign-in. */
export function blueskyMessage(err) {
  if (err instanceof BlueskyError) {
    if (err.code === 'AuthFailed') return "Bluesky didn't accept that app password.";
    if (err.code === 'Network') return "Couldn't reach Bluesky. Check your connection and try again.";
  }
  return err?.message || 'Bluesky check failed.';
}

/**
 * Whether editing a sent post is switched on (machine setting `bluesky.edits`; off by default).
 * @param {NodeJS.ProcessEnv} [env]
 */
export function blueskyEditsEnabled(env = process.env) {
  return readServices(env).bluesky?.edits === true;
}
