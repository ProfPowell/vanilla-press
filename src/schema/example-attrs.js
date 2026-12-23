/**
 * Which attribute names point a block at an example file, by tag. Shared by the
 * editor (editor/examples-client.js) and the app server ("Used on"), so it has no
 * browser or Node dependencies.
 *
 * @module schema/example-attrs
 */

/** True for an external address (`http://` or `https://`): not an example file. */
export const isExternalUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value.trim());

/** The attributes that name an example file, by block. */
export const FILE_ATTRS = {
  'code-block': ['src'],
  'browser-window': ['src'],
  'code-playground': ['html-src', 'css-src', 'js-src'],
  'terminal-window': ['session-src'],
};
