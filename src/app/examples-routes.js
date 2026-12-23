/**
 * A site's example files, read only: the list and one file's text. Every
 * response is JSON.
 *
 *   GET /api/sites/:id/examples                 { roots, files, truncated }
 *   GET /api/sites/:id/examples/file?path=...   { address, text, size, mtime, abs }
 *   GET /api/sites/:id/examples/used?path=...   { pages: [{ id, title, collection }] }
 *
 * @module app/examples-routes
 */

import { sendJson } from '../server/router.js';
import { listExamples, readExample, addressToFile, usedOn, ExampleError } from './examples.js';

/**
 * @param {Object} router
 * @param {string} prefix - `/api/sites/<id>`
 * @param {{ ws: { siteDir: string } }} ctx
 */
export function mountExampleRoutes(router, prefix, { ws, db }) {
  router.add('GET', `${prefix}/examples`, (req, res) => {
    sendJson(res, 200, listExamples(ws.siteDir));
  });

  // req.query.path is already decoded once by the router; it is not decoded again.
  router.add('GET', `${prefix}/examples/file`, (req, res) => {
    const path = req.query?.path;
    if (typeof path !== 'string' || !path) return sendJson(res, 400, { error: 'Give the address as ?path=' });
    try {
      const file = readExample(ws.siteDir, path);
      // abs: the file's real path, for "Open in VS Code"
      sendJson(res, 200, { ...file, abs: addressToFile(ws.siteDir, path) });
    } catch (err) {
      if (err instanceof ExampleError) return sendJson(res, err.status, { error: err.message });
      throw err;
    }
  });

  // The pages and posts that refer to the example.
  router.add('GET', `${prefix}/examples/used`, (req, res) => {
    const path = req.query?.path;
    if (typeof path !== 'string' || !path) return sendJson(res, 400, { error: 'Give the address as ?path=' });
    sendJson(res, 200, { pages: db ? usedOn(db, path) : [] });
  });
}
