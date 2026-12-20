/**
 * The outside services Vanilla Press can use, in groups for the Services screen.
 * `mode` is how a result is used: 'copy' downloads it into the site, 'link' only
 * links to it (never copied or edited).
 *
 * @module services/catalog
 */

/** @type {{ id: string, label: string }[]} */
export const SERVICE_GROUPS = [
  { id: 'image-search', label: 'Image search' },
  { id: 'sound-video', label: 'Sound and video' },
  { id: 'ai', label: 'AI generation' },
  { id: 'collection-lookups', label: 'Collection lookups' },
  { id: 'social', label: 'Social posting' },
];

/**
 * @typedef {{ id: string, label: string, group: string, needsKey: boolean,
 *   signupUrl: string|null, mode: 'copy'|'link', keyName?: string, keyParts?: string[], hint?: string }} Service
 *   keyParts: a key made of several pasted parts (IGDB's Client ID and Client Secret), stored joined by a newline.
 *   hint: a short line shown on the service's card (a usage limit, say).
 *   keyName: what the service's own key page calls the key to paste (default 'API key').
 */

/** @type {Service[]} */
export const SERVICES = [
  { id: 'openverse', label: 'Openverse', group: 'image-search', needsKey: false, signupUrl: null, mode: 'copy' },
  { id: 'pexels', label: 'Pexels', group: 'image-search', needsKey: true, signupUrl: 'https://www.pexels.com/api/', mode: 'copy' },
  { id: 'pixabay', label: 'Pixabay', group: 'image-search', needsKey: true, signupUrl: 'https://pixabay.com/api/docs/', mode: 'copy' },
  { id: 'unsplash', label: 'Unsplash', group: 'image-search', needsKey: true, signupUrl: 'https://unsplash.com/developers', mode: 'link', keyName: 'Access Key' },
  { id: 'openlibrary', label: 'Open Library', group: 'collection-lookups', needsKey: false, signupUrl: null, mode: 'link' },
  { id: 'upcitemdb', label: 'UPCitemdb', group: 'collection-lookups', needsKey: false, signupUrl: null, mode: 'link', hint: '100 barcode lookups a day' },
  { id: 'igdb', label: 'IGDB', group: 'collection-lookups', needsKey: true, signupUrl: 'https://dev.twitch.tv/console/apps', mode: 'link', keyParts: ['Client ID', 'Client Secret'] },
  { id: 'bluesky', label: 'Bluesky', group: 'social', needsKey: true, signupUrl: 'https://bsky.app/settings/app-passwords', mode: 'link', keyParts: ['Handle', 'App password'] },
];
