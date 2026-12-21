/**
 * What the Post settings panel shows: the publishing status box, the
 * Collection choices, the URL prefix (a page's Address), a page's Section, the
 * layout's content note, the Featured image and Appearance. Pure (no DOM), for meta-panel.js.
 *
 * @module editor/settings-view
 */

import { collectionOutput, isValidAddress, HOME_SLUG } from '../../../src/sync/paths.js';
import { mediaFileOf } from '../../../src/media/usage.js';
import { validAccess } from '../../../src/schema/content-schema.js';
import { SAFE_ID, ADJUST_ID } from '../../../src/themes/theme-setting.js';

const NOT_LIVE_NOTE = "Your saved edits aren't on the live site yet. Update builds the site and pushes them.";
const DRAFT_NOTE = 'Publish builds the site and puts this post live.';

/**
 * The status box: "Published Nov 3, 2026" (with the not-live note while a
 * published post's saved edits wait for Update), or "Draft".
 * @param {{ status?: string, published?: string }} meta
 * @param {{ liveOutOfDate: boolean, locale?: string }} options - locale: the browser's by default
 * @returns {{ title: string, note: string|null }}
 */
export function statusBox(meta, { liveOutOfDate, locale } = {}) {
  if (meta?.status !== 'published') return { title: 'Draft', note: DRAFT_NOTE };
  const day = publishedDay(meta, locale);
  return { title: `Published${day ? ` ${day}` : ''}`, note: liveOutOfDate ? NOT_LIVE_NOTE : null };
}

/**
 * The post's published day, e.g. "Nov 3, 2026", or '' without a valid date.
 * A date-only value ("2026-11-03", as imported front matter gives) is the
 * written calendar day in every time zone; a timestamp is shown in local time.
 * @param {{ published?: string }} meta
 * @param {string} [locale] - the browser's by default
 * @returns {string}
 */
export function publishedDay(meta, locale) {
  const value = meta?.published;
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
  return date.toLocaleDateString(locale, {
    year: 'numeric', month: 'short', day: 'numeric', ...(dateOnly ? { timeZone: 'UTC' } : {}),
  });
}

/**
 * The Collection select's options: the site's `collections` config names in
 * order, plus `current` when the config doesn't list it.
 * @param {Object|null|undefined} collectionsConfig
 * @param {string} current
 * @returns {string[]}
 */
export function collectionOptions(collectionsConfig, current) {
  const names = collectionsConfig && typeof collectionsConfig === 'object' ? Object.keys(collectionsConfig) : [];
  return current && !names.includes(current) ? [...names, current] : names;
}

/**
 * The Layout select's options: the collection default first, then the
 * non-abstract layouts by label (unusable ones disabled), then the
 * document's own layout when the listing doesn't have it (its file was
 * deleted or the listing failed): kept, shown as "<name> (missing)".
 * @param {{ layouts?: Array<{ name: string, label?: string, abstract?: boolean, usable?: boolean }> }|null} listing
 * @param {{ collectionLayout?: string, current?: string }} [options]
 * @returns {Array<{ value: string, label: string, disabled?: boolean }>}
 */
export function layoutChoices(listing, { collectionLayout = '', current = '' } = {}) {
  const all = Array.isArray(listing?.layouts) ? listing.layouts : [];
  const options = [{ value: '', label: `Collection default (${collectionLayout || 'none'})` }];
  const shown = all.filter((l) => !l.abstract)
    .map((l) => ({ value: l.name, label: l.label || l.name, usable: l.usable !== false }))
    .sort((a, b) => a.label.localeCompare(b.label));
  for (const l of shown) {
    options.push(l.usable ? { value: l.value, label: l.label } : { value: l.value, label: l.label, disabled: true });
  }
  if (current && !all.some((l) => l.name === current)) options.push({ value: current, label: `${current} (missing)` });
  return options;
}

/**
 * The URL before the slug: `/<collection>/`, the collection's configured
 * `path` when it sets one, `/` for pages (postUrlPath's rule).
 * @param {string} collection
 * @param {Object} [collectionsConfig]
 * @returns {string}
 */
export function urlPrefix(collection, collectionsConfig) {
  const dir = collectionOutput(collection, collectionsConfig || {}).path.replace(/^\/+|\/+$/g, '');
  return `/${dir ? dir + '/' : ''}`;
}

const ADDRESS_HINT = 'Use / for folders, as in node-tutorial/setup.';
const HOME_HINT = "The home page. Its address can't change.";
const ADDRESS_ERROR = 'Use lowercase letters, digits, - . _ and / between folders.';

/**
 * The URL field. A page's slug is its whole address (folders joined by `/`),
 * so it is labelled Address with the prefix `/`; the home page (`index`) shows
 * `/` alone, read-only. Every other collection: URL, its collection prefix, as before.
 * @param {{ collection?: string, slug?: string }} meta
 * @param {Object} [collectionsConfig]
 * @returns {{ label: string, prefix: string, value: string, hint: string|null, readOnly: boolean }}
 */
export function addressField(meta, collectionsConfig) {
  const collection = meta?.collection || 'posts';
  const slug = meta?.slug || '';
  if (collection !== 'pages') {
    return { label: 'URL', prefix: urlPrefix(collection, collectionsConfig), value: slug, hint: null, readOnly: false };
  }
  if (slug === HOME_SLUG) return { label: 'Address', prefix: '/', value: '', hint: HOME_HINT, readOnly: true };
  return { label: 'Address', prefix: '/', value: slug, hint: ADDRESS_HINT, readOnly: false };
}

/**
 * What was typed in a page's Address field: the slug to store (spaces and
 * slashes at the ends dropped), or the message when `isValidAddress` refuses it.
 * @param {string} text
 * @returns {{ slug: string|null, error: string|null }}
 */
export function addressInput(text) {
  const slug = String(text ?? '').trim().replace(/^\/+|\/+$/g, '');
  return isValidAddress(slug) ? { slug, error: null } : { slug: null, error: ADDRESS_ERROR };
}

/**
 * Whether a layout's HTML places the page's text (`${content}`, outside comments).
 * @param {string} layoutHtml
 * @returns {boolean}
 */
export function layoutShowsContent(layoutHtml) {
  if (typeof layoutHtml !== 'string') return false;
  return /\$\{\s*content\s*\}/.test(layoutHtml.replace(/<!--[\s\S]*?-->/g, ''));
}

const NO_CONTENT_NOTE = "This layout doesn't show the page's text.";

/**
 * The note under a page's Layout select when its layout (its own, else the
 * collection default) doesn't show the page's text: the listing's
 * `showsContent` is false. Unknown (not listed, or no flag): no note.
 * @param {{ collection?: string, layout?: string }} meta
 * @param {{ layouts?: Array<{ name: string, showsContent?: boolean }> }|null} listing - GET /layouts
 * @param {string} [collectionLayout]
 * @returns {string|null}
 */
export function layoutContentNote(meta, listing, collectionLayout = '') {
  if (meta?.collection !== 'pages') return null;
  const name = meta.layout || collectionLayout;
  const entry = (Array.isArray(listing?.layouts) ? listing.layouts : []).find((l) => l.name === name);
  return entry?.showsContent === false ? NO_CONTENT_NOTE : null;
}

/** The section a page's address puts it in: the one whose slug (its id when it has none) is the first folder. */
const addressSection = (sections, slug) => {
  const first = typeof slug === 'string' ? slug.split('/')[0] : '';
  return first ? sections.find((s) => (s.slug || s.id) === first) || null : null;
};

/**
 * The document's section (for its level): its own `section`, else for a page
 * the one its address puts it in (the server's `documentAccess` rule). Null when none.
 * @param {{ collection?: string, slug?: string, section?: string }} meta
 * @param {Array<{ id: string, slug?: string, label?: string, access?: string|null }>} sections
 * @returns {{ id: string, slug?: string, label?: string, access?: string|null }|null}
 */
export function documentSection(meta, sections) {
  const list = Array.isArray(sections) ? sections : [];
  if (meta?.section) return list.find((s) => s.id === meta.section) || null;
  return meta?.collection === 'pages' ? addressSection(list, meta.slug) : null;
}

/**
 * A page's Section select: shown for pages only. The first choice is no
 * section of its own, named for the one its address gives when there is one;
 * then the site's sections; a stored section the site no longer has is kept, marked missing.
 * @param {{ collection?: string, slug?: string, section?: string }} meta
 * @param {Array<{ id: string, slug?: string, label?: string }>} sections
 * @returns {{ shown: boolean, value: string, options: Array<{ value: string, label: string }> }}
 */
export function sectionField(meta, sections) {
  const list = Array.isArray(sections) ? sections : [];
  const value = meta?.section || '';
  const fromAddress = addressSection(list, meta?.slug);
  const options = [
    { value: '', label: fromAddress ? `From the address (${fromAddress.label || fromAddress.id})` : 'None' },
    ...list.map((s) => ({ value: s.id, label: s.label || s.id })),
  ];
  if (value && !list.some((s) => s.id === value)) options.push({ value, label: `${value} (missing)` });
  return { shown: meta?.collection === 'pages', value, options };
}

/**
 * The Featured image field: whether the post has one, its URL and the name to show
 * (the file name for `/media/<file>`, else the URL).
 * @param {{ image?: string|null }} meta
 * @returns {{ set: boolean, src: string|null, name: string|null }}
 */
export function featuredModel(meta) {
  const src = meta?.image;
  if (typeof src !== 'string' || !src) return { set: false, src: null, name: null };
  return { set: true, src, name: mediaFileOf(src) || src };
}

/** How many theme cards Appearance shows before "All N themes" (as the Theme screen, R14). */
export const APPEARANCE_CARD_LIMIT = 8;

/**
 * The themes a post can take, in card order (R14): `current` first, then
 * custom themes, then the list order. The adjustments file is not a theme.
 * @param {{ setting: { adjust?: string|null }|null, themes: Array<{ id: string, name?: string, custom?: boolean, only?: string }> }} data
 * @param {string|null} [current]
 * @returns {Array<{ id: string, name?: string, custom?: boolean, only?: string }>}
 */
export function pageThemeChoices({ setting, themes } = {}, current = null) {
  const list = (Array.isArray(themes) ? themes : [])
    .filter((t) => t && SAFE_ID.test(t.id) && t.id !== ADJUST_ID && t.id !== setting?.adjust);
  return [
    ...list.filter((t) => t.id === current),
    ...list.filter((t) => t.id !== current && t.custom),
    ...list.filter((t) => t.id !== current && !t.custom),
  ];
}

/**
 * The Appearance section: the site theme or the post's own theme, the theme
 * cards (`pageThemeChoices` order; the first 8 unless expanded, with an
 * "All N themes" / "Fewer themes" toggle), the "Apply to" scope and the note
 * saying what is stored with the post (`noteKeys`: its key part, set as code).
 * An unsafe `meta.theme` counts as none; an empty `themeScope` as page.
 * `unknown`: a note when the site's own VB copy (`vb.source` "site") has no theme `meta.theme`.
 * @param {{ theme?: string, themeScope?: string }} meta
 * @param {{ setting: { name?: string, adjust?: string|null }|null,
 *   themes: Array<{ id: string, name?: string, custom?: boolean, only?: string }>, siteId?: string, expanded?: boolean,
 *   vb?: { source?: string }|null }} data
 * @returns {{ own: boolean, siteName: string, cards: Array<{ id: string, name: string, pressed: boolean,
 *   only: 'light'|'dark'|null }>, total: number, toggleText: string|null, scope: 'page'|'article',
 *   note: string|null, noteKeys: string|null, unknown: string|null, adjustHref: string }}
 */
export function appearanceModel(meta, { setting, themes, siteId = '', expanded = false, vb = null } = {}) {
  const theme = typeof meta?.theme === 'string' && SAFE_ID.test(meta.theme) ? meta.theme : null;
  const ordered = pageThemeChoices({ setting, themes }, theme);
  const siteTheme = setting?.name || 'default';
  const siteName = ordered.find((t) => t.id === siteTheme)?.name || (siteTheme === 'default' ? 'Default' : siteTheme);
  const scope = theme && meta.themeScope === 'article' ? 'article' : 'page';
  const total = ordered.length;
  const shown = expanded ? ordered : ordered.slice(0, APPEARANCE_CARD_LIMIT);
  const noteKeys = theme ? `theme: "${theme}"${scope === 'article' ? ', themeScope: "article"' : ''}` : null;
  return {
    own: !!theme,
    siteName,
    cards: theme
      ? shown.map((t) => ({
        id: t.id,
        name: t.name || t.id,
        pressed: t.id === theme,
        only: t.only === 'light' || t.only === 'dark' ? t.only : null,
      }))
      : [],
    total,
    toggleText: theme && total > APPEARANCE_CARD_LIMIT ? (expanded ? 'Fewer themes' : `All ${total} themes`) : null,
    scope,
    note: noteKeys ? `Saved with this post as ${noteKeys}. The site theme and other pages are unchanged.` : null,
    noteKeys,
    unknown: theme && vb?.source === 'site' && !ordered.some((t) => t.id === theme)
      ? `This site's Vanilla Breeze has no theme "${theme}". Pick another theme for this post.`
      : null,
    adjustHref: `/app/site.html?site=${encodeURIComponent(siteId)}&section=theme`,
  };
}

const ACCESS_LABELS = { public: 'Public', friends: 'Friends', private: 'Private' };

/** Rank of a level: public 0, friends 1, private 2; absent is public, an unknown level is private. */
const accessRank = (level) => {
  if (level == null || level === '') return 0;
  const i = validAccess.indexOf(level);
  return i < 0 ? validAccess.length - 1 : i;
};

/**
 * The "Who can see this" select and its section line. The choices below the
 * section's level are disabled (not removed). A stored level below the section's
 * is shown as the section's, with a note; the stored value itself is not changed here.
 * @param {{ access?: string }} meta
 * @param {{ label?: string, access?: string|null }|null} [section] - the post's section, when the site has one
 * @returns {{ options: Array<{ value: string, label: string, disabled?: boolean }>, value: string,
 *   line: string|null, note: string|null }}
 */
export function accessModel(meta, section = null) {
  const floor = accessRank(section?.access);
  const stored = accessRank(meta?.access);
  const effective = Math.max(floor, stored);
  const floorName = validAccess[floor];
  return {
    options: validAccess.map((value, i) => (i < floor
      ? { value, label: ACCESS_LABELS[value], disabled: true }
      : { value, label: ACCESS_LABELS[value] })),
    value: validAccess[effective],
    line: floor > 0 ? `Section: ${section.label || 'section'} — 🔒 ${ACCESS_LABELS[floorName]}` : null,
    note: floor > stored
      ? `This post's section is ${ACCESS_LABELS[floorName]}, so the post is too. Its own setting is ${ACCESS_LABELS[validAccess[stored]]}.`
      : null,
  };
}
