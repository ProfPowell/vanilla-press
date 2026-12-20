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
  const clean = handle.replace(/^@/, '').trim();
  return clean && appPassword ? { handle: clean, appPassword } : null;
}

/**
 * Sign in with the saved key and confirm it is the account the site archives.
 * @param {{ env?: NodeJS.ProcessEnv, siteDir: string, fetch?: typeof fetch }} opts
 * @throws {BlueskyError}
 */
export async function openBlueskyClient({ env = process.env, siteDir, fetch = globalThis.fetch } = {}) {
  const creds = blueskyCredentials(env);
  if (!creds) throw new BlueskyError('Other', 'Add your Bluesky handle and app password first.');
  if (!hasArchivedBluesky(siteDir)) {
    throw new BlueskyError('Other', 'Mark your Bluesky account to archive in Social settings first.');
  }
  const client = await createBlueskyClient({
    ...creds,
    fetch,
    ...(env.VP_BLUESKY_PLC_URL ? { plcUrl: env.VP_BLUESKY_PLC_URL } : {}),
    ...(env.VP_BLUESKY_APPVIEW_URL ? { appViewUrl: env.VP_BLUESKY_APPVIEW_URL } : {}),
  });
  if (client.did !== archivedBlueskyDid(siteDir)) {
    throw new BlueskyError('Other', `This app password is for ${client.handle}, but your site archives a different Bluesky account.`);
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
