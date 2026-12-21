/**
 * API client for Vanilla Press editor.
 *
 * Thin fetch wrapper for all content API endpoints.
 * All methods return parsed JSON or throw on error.
 *
 * @module editor/api-client
 */

import { SITE, apiBase } from './site-context.js';
import { uploadMedia as uploadFile } from './media-upload.js';

/** `/api/sites/<site>` in the app's editor (`?site=`), else `/api` (`vp serve`). */
const BASE = apiBase(SITE);
/** The app's own routes (web image search): the same for every site. */
const APP_BASE = '/api';

let workspacePromise = null;

/** The JSON body of publish, update and unpublish: only what the caller set. */
function publishBody({ confirmAccessWarnings, share, deleteBluesky, takeOver } = {}) {
  const body = {
    ...(confirmAccessWarnings ? { confirmAccessWarnings: true } : {}),
    ...(takeOver === true ? { takeOver: true } : {}),
    ...(share ? { share } : {}),
    ...(typeof deleteBluesky === 'boolean' ? { deleteBluesky } : {}),
  };
  return Object.keys(body).length ? { body } : {};
}

/**
 * The editor's open document for uploads and web-image copies: () => { id, access,
 * section, collection, slug } (set by the editor; null elsewhere, e.g. the media
 * library: public). A page's collection and address give its section before its first save.
 * @type {(() => { id?: string, access?: string, section?: string, collection?: string, slug?: string })|null}
 */
let documentContext = null;

/**
 * Make an API request.
 * @param {string} path
 * @param {Object} [options]
 * @returns {Promise<*>}
 */
async function request(path, options = {}) {
  const { method = 'GET', body, query, base = BASE } = options;

  let url = `${base}${path}`;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        params.set(k, v);
      }
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }

  const fetchOptions = { method };
  if (body !== undefined) {
    fetchOptions.headers = { 'Content-Type': 'application/json' };
    fetchOptions.body = JSON.stringify(body);
  }

  const res = await fetch(url, fetchOptions);
  const data = await parseBody(res);

  if (!res.ok) {
    const err = new Error(data.error || `API error ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

/**
 * Parse a response body as JSON. A non-JSON body (e.g. a text/plain 500)
 * becomes `{ error: <its text> }` when the response is an error.
 * @param {Response} res
 * @returns {Promise<*>}
 */
async function parseBody(res) {
  if (res.status === 204) return null;
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    if (res.ok) throw new Error(`API returned invalid JSON (${res.status})`);
    return { error: text.trim() || `API error ${res.status}` };
  }
}

export const api = {
  /** List documents, optionally filtered by collection and status. */
  listDocuments(collection, status) {
    return request('/documents', { query: { collection, status } });
  },

  /** Get a single document by ID. */
  getDocument(id) {
    return request(`/documents/${encodeURIComponent(id)}`);
  },

  /** Create a new document. */
  createDocument(doc) {
    return request('/documents', { method: 'POST', body: doc });
  },

  /** Update an existing document. */
  updateDocument(id, doc) {
    return request(`/documents/${encodeURIComponent(id)}`, { method: 'PUT', body: doc });
  },

  /** Replace the stored document with its version on disk (after a 409). */
  reloadDocument(id) {
    return request(`/documents/${encodeURIComponent(id)}/reload`, { method: 'POST' });
  },

  /** Which site is being edited: { site, syncEnabled, previewUrl }. Cached. */
  getWorkspace() {
    workspacePromise ||= request('/workspace');
    return workspacePromise;
  },

  /** Delete a document. */
  deleteDocument(id) {
    return request(`/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  /** List all collection names. */
  listCollections() {
    return request('/collections');
  },

  /** The site's layouts: { supported, message, layouts: [{ name, label, abstract, usable, editable, missing, slots }] }. */
  getLayouts() {
    return request('/layouts');
  },

  /** The site's sections: { sections: [{ id, label, access|null }] } (GET /sections). */
  getSections() {
    return request('/sections');
  },

  /** Full-text search. */
  search(query) {
    return request('/search', { query: { q: query } });
  },

  /** Sync every document to the site. */
  syncAll() {
    return request('/sync', { method: 'POST' });
  },

  /**
   * Upload one media file: the new MediaItem (plus `large`). Errors say what went wrong.
   * @param {File} file
   * @param {{ alt?: string|null, credit?: object, source?: string, onProgress?: (fraction: number) => void }} [opts]
   */
  uploadMedia(file, opts = {}) {
    return uploadFile(BASE, file, { ...opts, document: documentContext ? documentContext() : opts.document });
  },

  /**
   * Uploads and web-image copies made from now on belong to this document (the
   * server gives them its level: its own or its section's, whichever is higher).
   * @param {(() => { id?: string, access?: string, section?: string, collection?: string, slug?: string })|null} fn
   */
  setDocumentContext(fn) {
    documentContext = typeof fn === 'function' ? fn : null;
  },

  /**
   * Search the web image services (app only): { results, errors, hasMore, ready } (ready: how many sources were searched).
   * @param {string} q
   * @param {{ page?: number, for?: 'picker'|'library' }} [opts]
   */
  searchWebImages(q, { page = 1, for: purpose = 'picker' } = {}) {
    return request('/web-images', { base: APP_BASE, query: { q, page, for: purpose } });
  },

  /** The same-origin URL of a copy-mode search result's image bytes (app only). */
  webImageUrl(source, id) {
    return `${APP_BASE}/web-images/${encodeURIComponent(source)}/${encodeURIComponent(id)}/image`;
  },

  /**
   * Add a search result to the library: a copy with the search's credit, or for an
   * Unsplash photo a linked item (the server pings Unsplash). `existing: true` when
   * the library already had that photo.
   */
  importWebImage({ source, id, alt }) {
    const doc = documentContext ? documentContext() : null;
    const from = doc ? {
      ...(doc.id ? { document: doc.id } : {}),
      ...(doc.access != null ? { documentAccess: doc.access } : {}),
      ...(doc.section != null ? { documentSection: doc.section } : {}),
      ...(doc.collection ? { documentCollection: doc.collection } : {}),
      ...(doc.slug ? { documentSlug: doc.slug } : {}),
    } : {};
    return request('/media/import', { method: 'POST', body: { source, id, alt, ...from } });
  },

  /** List the media library: MediaItem[]. */
  listMedia() {
    return request('/media');
  },

  /** Set a file's alt text (`null` never written, `""` decorative): the updated MediaItem. */
  setMediaAlt(id, alt) {
    return request(`/media/${encodeURIComponent(id)}`, { method: 'PUT', body: { alt } });
  },

  /** Delete a media file (409 when a published post uses it). */
  deleteMedia(id) {
    return request(`/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  /** List available Vanilla Breeze themes: [{ id, name, tier, file }]. */
  listThemes() {
    return request('/themes');
  },

  /** The site's theme (site mode): { setting, vb, themes, pages, preview } (GET /theme). */
  getTheme() {
    return request('/theme');
  },

  /** Get a config value. Returns { key, value }. */
  getConfig(key) {
    return request(`/config/${encodeURIComponent(key)}`);
  },

  /** Set a config value. */
  setConfig(key, value) {
    return request(`/config/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: { value },
    });
  },

  /** Get all config as an object. */
  getAllConfig() {
    return request('/config');
  },

  /** Component packages: { cookSupportsPackages, packages: PackageState[] }. */
  listComponents() {
    return request('/components');
  },

  /** The site's profile links as Cook draws them: { html } ('' when none). 409 when Cook is too old. */
  socialLinks(query = {}) {
    return request('/social/links', { query });
  },

  /** The site's catalogs (GET /catalogs): { catalogs: [{ id, slug, title, ... }] }. */
  listCatalogs() {
    return request('/catalogs');
  },

  /** One catalog's items (GET /catalogs/:id/items): { items: [{ slug, title, status, ... }] }. */
  listCatalogItems(catalogId) {
    return request(`/catalogs/${encodeURIComponent(catalogId)}/items`);
  },

  /** The site's Social data (GET /social): { accounts, cookReady, ... }; each account has `service`, `handle`, `hidden`. */
  social() {
    return request('/social');
  },

  /**
   * A `<social-feed>` as Cook draws it from the feed snapshots: { html } ('' when no feed
   * accounts). Query: accounts, tags, items, hide-counts. 409 when Cook is older than 2.12.0.
   */
  socialFeed(query = {}) {
    return request('/social/feed', { query });
  },

  // --- App only (per-site base, `?site=`) ---

  /**
   * Turn a component package on or off: the package's new PackageState. Errors carry
   * `data` (409 `posts` that use it; 502 npm's `log`).
   */
  setComponent(pkg, enabled) {
    return request(`/components/${encodeURIComponent(pkg)}`, { method: 'PUT', body: { enabled } });
  },

  /**
   * Publish: build, commit and push. { status: 'pushed'|'saved', url }; errors carry `data` (log, files).
   * `options.share` is `{ kind: 'short'|'card'|'thread', text?, later? }` for Bluesky;
   * `options.takeOver: true` replaces a page Vanilla Press didn't make at the address (after a 409 `take-over`).
   */
  publishDocument(id, options = {}) {
    return request(`/documents/${encodeURIComponent(id)}/publish`, { method: 'POST', ...publishBody(options) });
  },

  /** Update a published post: its saved edits go live. Same shape as publishDocument. (Not updateDocument: that is the save.) */
  updatePost(id, options = {}) {
    return request(`/documents/${encodeURIComponent(id)}/update`, { method: 'POST', ...publishBody(options) });
  },

  /** Unpublish: same shape as publishDocument. `options.deleteBluesky: false` keeps the sent Bluesky posts. */
  unpublishDocument(id, options = {}) {
    return request(`/documents/${encodeURIComponent(id)}/unpublish`, { method: 'POST', ...publishBody(options) });
  },

  /** A post's Bluesky shares: { shares: [{ id, docId, kind, status, error }] }. */
  getDocumentShares(id) {
    return request(`/documents/${encodeURIComponent(id)}/shares`);
  },

  /** Whether a published post has saved edits that are not live yet: { notLive }. */
  getDocumentState(id) {
    return request(`/documents/${encodeURIComponent(id)}/state`);
  },

  /** Whether the published page is live: { live, url }. */
  getLive(id) {
    return request(`/documents/${encodeURIComponent(id)}/live`);
  },

  /** What a short post would look like on Bluesky: { posts: [{ text, count, images, card }], warnings, omitted }. `body.blocks` previews the text on screen. */
  previewShares(id, body) {
    return request(`/documents/${encodeURIComponent(id)}/shares/preview`, { method: 'POST', body });
  },

  /** The Services screen's state, with no keys: { groups: [{ services: [{ id, ready }] }] } (app only). */
  getServices() {
    return request('/services', { base: APP_BASE });
  },

  /** Backup state: { pending, lastPushAt, error, connected, lastPushKind }. */
  getStatus() {
    return request('/status');
  },

  /**
   * Build a post as it would be published, at its own address in a private
   * copy of the site (nothing is written to the site), published or not:
   * { ok: true, url } or { ok: false, log }.
   */
  previewDocument(docId) {
    return request('/doc-preview', { method: 'POST', body: { docId } });
  },
};
