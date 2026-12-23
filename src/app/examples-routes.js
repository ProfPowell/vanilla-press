/**
 * A site's example files, read only: the list and one file's text. Every
 * response is JSON.
 *
 *   GET /api/sites/:id/examples                 { roots, files, truncated }
 *   GET /api/sites/:id/examples/file?path=...   { address, text, size, mtime }
 *
 * @module app/examples-routes
 */

import { sendJson } from '../server/router.js';
import { listExamples, readExample, ExampleError } from './examples.js';

/**
 * @param {Object} router
 * @param {string} prefix - `/api/sites/<id>`
 * @param {{ ws: { siteDir: string } }} ctx
 */
export function mountExampleRoutes(router, prefix, { ws }) {
  router.add('GET', `${prefix}/examples`, (req, res) => {
    sendJson(res, 200, listExamples(ws.siteDir));
  });

  // req.query.path is already decoded once by the router; it is not decoded again.
  router.add('GET', `${prefix}/examples/file`, (req, res) => {
    const path = req.query?.path;
    if (typeof path !== 'string' || !path) return sendJson(res, 400, { error: 'Give the address as ?path=' });
    try {
      sendJson(res, 200, readExample(ws.siteDir, path));
    } catch (err) {
      if (err instanceof ExampleError) return sendJson(res, err.status, { error: err.message });
      throw err;
    }
  });
}
