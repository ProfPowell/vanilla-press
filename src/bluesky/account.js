// The Bluesky account VP posts from: the app password and handle saved on the Services
// screen, held to the one account the site archives (config/social.json).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceKey, readServices } from '../services/store.js';
import { createBlueskyClient, BlueskyError } from './client.js';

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

export const MARK_FIRST = 'Mark your Bluesky account to archive in Social settings first.';
export const SAVE_ID_FIRST = "Save your Bluesky account's ID in Social settings first.";
const DIFFERENT = 'your site archives a different Bluesky account.';

/** Sign in with the saved key (no site check). Uses the stand-in addresses when env sets them. */
export async function signInBluesky({ env = process.env, fetch = globalThis.fetch } = {}) {
  const creds = blueskyCredentials(env);
  if (!creds) throw new BlueskyError('Other', 'Add your Bluesky handle and app password first.');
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
  if (!blueskyCredentials(env)) throw new BlueskyError('Other', 'Add your Bluesky handle and app password first.');
  if (!hasArchivedBluesky(siteDir)) throw new BlueskyError('Other', MARK_FIRST);
  if (!archivedBlueskyDid(siteDir)) throw new BlueskyError('Other', SAVE_ID_FIRST);
  const client = await signInBluesky({ env, fetch });
  if (client.did !== archivedBlueskyDid(siteDir)) {
    throw new BlueskyError('Other', `This app password is for ${client.handle}, but ${DIFFERENT}`);
  }
  return client;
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
