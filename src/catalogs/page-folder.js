/**
 * Where a catalog's pages are on the site (pure; browser-safe).
 *
 * @module catalogs/page-folder
 */

/**
 * A catalog's page folder, without slashes at the ends: in a section, the
 * section's slug (its id when it has none, or when the section is gone);
 * otherwise `collections/<catalog slug>`.
 * @param {{ slug: string, section?: string|null }} catalog
 * @param {Array<{ id: string, slug?: string }>} [sections]
 * @returns {string}
 */
export function catalogPageFolder(catalog, sections = []) {
  if (!catalog.section) return `collections/${catalog.slug}`;
  return sections.find((s) => s.id === catalog.section)?.slug || catalog.section;
}
