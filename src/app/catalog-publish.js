/**
 * Publish a collection ("catalog") to the site: an item's Publish or Unpublish, or
 * the collection's own design or level. Same steps as a post's (setPublished):
 * checks, status change, data file, build check (a failure puts the status and
 * the file back), commit, push.
 *
 * @module app/catalog-publish
 */

import { GitNotConnectedError } from '../git/git.js';
import { getCatalog, listItems, getItem, updateItem, restoreItem } from '../store/catalogs.js';
import { catalogFilePath, writeCatalogFile, photoAccessWarnings } from '../sync/catalog-files.js';
import { writeMediaJson } from '../sync/site-files.js';
import { isMissing } from '../sync/media-library.js';
import { readSections } from '../sync/section-access.js';
import { higherAccess } from '../access/levels.js';
import { snapshotFile, restoreFile } from './site-theme.js';
import { BuildError, PublishRejectedError, buildCheck, readSiteUrl } from './publish.js';

const photoFiles = (items) => [...new Set(items.flatMap((i) => (i.photos ?? []).map((p) => p?.file).filter(Boolean)))];

/**
 * @param {{
 *   ws: import('../workspace/workspace.js').Workspace,
 *   db: import('better-sqlite3').Database,
 *   catalogId: string,
 *   change: { itemId: string, publish: boolean } | { itemIds: string[], publish: true } | null,
 *   confirmRaisePhotoAccess?: boolean,
 *   deps: { ensureInstalled: Function, runBuild: Function, commitPaths: Function, push: Function,
 *     gitStatus: Function, readSiteUrl?: Function },
 * }} options - change: an item's Publish (`publish: true`) or Unpublish; `itemIds` publishes
 *   many items in one step (one write, one build check, one commit, one push); null re-publishes
 *   the collection itself (its design or level) with the items already published.
 *   Every item the file will hold (the published items after the change) is checked at
 *   the collection's current level: refused (422) with no title, with a photo that has
 *   no media row (no override: it would be public on the site) or is missing from
 *   src/media, and (409, body `photoWarnings` from photoAccessWarnings) when a photo is
 *   less restricted than its item, until confirmRaisePhotoAccess: then each such photo's
 *   media level is raised to what its items need and content/media.json rewritten.
 *   The commit carries every photo those items use.
 * @returns {Promise<{ status: 'pushed'|'saved', sha: string|null, url: string|null }>}
 *   url: the item's (or collection's) page, null for Unpublish or without a siteUrl
 * @throws {BuildError|PublishRejectedError|Error} git errors propagate (GitConflictError, ...)
 */
export async function publishCatalog({ ws, db, catalogId, change = null, confirmRaisePhotoAccess = false, deps }) {
  const catalog = getCatalog(db, catalogId);
  if (!catalog) throw new PublishRejectedError(404, { error: 'Collection not found' });
  const many = !!change?.itemIds;
  const ids = change ? (many ? [...new Set(change.itemIds)] : [change.itemId]) : [];
  const previousItems = ids.map((id) => getItem(db, id));
  if (previousItems.some((p) => !p || p.catalogId !== catalog.id)) throw new PublishRejectedError(404, { error: 'Item not found' });
  const changing = new Set(ids);

  // Every item the written file will hold (the published ones, after the change) is
  // checked, at its level under the collection's current level, and its photos committed.
  const going = listItems(db, catalog.id).filter((i) => (changing.has(i.id) ? change.publish : i.status === 'published'));
  const untitled = going.find((i) => !String(i.title ?? '').trim());
  if (untitled) {
    throw new PublishRejectedError(422, { error: many ? `Give the item “${untitled.slug}” a title before publishing.` : 'Give the item a title before publishing.' });
  }
  // A photo with no media row has no level: the site would show it as public. Fail closed.
  const mediaRow = db.prepare('SELECT url FROM media WHERE filename = ?');
  const files = photoFiles(going);
  const unlisted = files.filter((file) => !mediaRow.get(file));
  if (unlisted.length) {
    // Name the items too: the file name alone doesn't say which item to open.
    const usedBy = (file) => going.filter((i) => (i.photos ?? []).some((p) => p?.file === file)).map((i) => `“${i.title}”`).join(', ');
    throw new PublishRejectedError(422, {
      error: `${unlisted.length === 1 ? "This photo isn't" : "These photos aren't"} in the media library: ${unlisted.map((f) => `${f} (in ${usedBy(f)})`).join(', ')}. Re-add ${unlisted.length === 1 ? 'it' : 'them'} to the item.`,
    });
  }
  const missing = files.filter((file) => isMissing(ws.mediaDir, file, mediaRow.get(file).url ?? null));
  if (missing.length) {
    throw new PublishRejectedError(422, {
      error: `Photos missing from src/media: ${missing.join(', ')}. Remove them or add the files, then publish.`,
    });
  }

  // A photo less restricted than its item would show in a tree the item is not in: ask first.
  const photoWarnings = photoAccessWarnings(db, catalog, going);
  if (photoWarnings.length && !confirmRaisePhotoAccess) {
    throw new PublishRejectedError(409, {
      error: `These photos are less restricted than the items using them: ${photoWarnings.map((w) => `${w.file} (${w.access}, needs ${w.needed})`).join(', ')}. Confirm to raise them.`,
      photoWarnings,
    });
  }
  if (photoWarnings.length) {
    const raise = new Map();
    for (const w of photoWarnings) raise.set(w.file, higherAccess(raise.get(w.file), w.needed));
    const set = db.prepare('UPDATE media SET access = ? WHERE filename = ?');
    db.transaction(() => { for (const [file, access] of raise) set.run(access, file); })();
    writeMediaJson(ws, db);
  }

  // 1. The status change (a first publish sets `published`), then the data file.
  const file = catalogFilePath(ws, catalog.slug);
  const fileBefore = snapshotFile(file);
  const updated = previousItems.map((p) => updateItem(db, p.id, { status: change.publish ? 'published' : 'draft' }));
  const item = many ? null : updated[0] ?? null;
  const undo = () => {
    for (const p of previousItems) restoreItem(db, p);
    restoreFile(file, fileBefore);
  };
  try {
    writeCatalogFile(ws, db, catalog.id);
  } catch (err) {
    undo();
    throw err;
  }

  // 2. Build check; on failure put the previous status and file back.
  const build = await buildCheck(ws, deps);
  if (!build.ok) {
    undo();
    throw new BuildError(build.log);
  }

  // 3. Commit the data file, media.json and the photos.
  const status = await deps.gitStatus(ws.siteDir);
  let sha = null;
  if (status.isRepo) {
    const photos = files.map((f) => `src/media/${f}`);
    const paths = [`content/catalogs/${catalog.slug}.json`, 'content/media.json', ...photos];
    const message = !change ? `Update collection: ${catalog.title}`
      : many ? `Publish ${ids.length} ${ids.length === 1 ? 'item' : 'items'} in ${catalog.title}`
      : `${change.publish ? 'Publish' : 'Unpublish'} collection item: ${item.title}`;
    sha = await deps.commitPaths(ws.siteDir, paths, message);
  }

  let url = null;
  if (!change || change.publish) {
    const siteUrl = await (deps.readSiteUrl || readSiteUrl)(ws.siteDir);
    // A catalog in a section lives under that section's slug (its id when sections.json lacks one).
    const section = catalog.section && readSections(ws.siteDir).find((s) => s.id === catalog.section);
    const path = catalog.section
      ? `/${section?.slug || catalog.section}/${item ? `${item.slug}/` : ''}`
      : `/collections/${catalog.slug}/${item ? `${item.slug}/` : ''}`;
    url = siteUrl ? siteUrl.replace(/\/+$/, '') + path : null;
  }

  // 4. Push (every local commit, earlier unpushed ones included).
  if (!status.isRepo || !status.hasRemote || !status.hasUpstream) return { status: 'saved', sha, url };
  try {
    await deps.push(ws.siteDir);
  } catch (err) {
    if (err instanceof GitNotConnectedError) return { status: 'saved', sha, url };
    throw err;
  }
  return { status: 'pushed', sha, url };
}
