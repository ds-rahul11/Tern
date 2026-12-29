import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, ConflictError } from './store.js';
import { execute } from './send.js';

/** Read the app's files from public/. Built executables pass their own embedded copy instead. */
function diskAssets() {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  return async (pathname) => {
    const file = path.join(root, pathname);
    if (!file.startsWith(root + path.sep)) return null;
    return fs.readFile(file).catch(() => null);
  };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const MAX_UPLOAD = 100 * 1024 * 1024;
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

export async function createServer({ dataDir, assets = diskAssets() }) {
  const store = await openStore(dataDir);

  async function api(req, res, pathname) {
    if (pathname === '/api/ping') return json(res, 200, { id: store.instanceId });
    if (req.headers['x-tern-token'] !== store.token) return json(res, 403, { error: 'Reload the page' });

    if (pathname === '/api/state' && req.method === 'GET') return json(res, 200, store.load());
    if (pathname === '/api/state' && req.method === 'PUT') {
      const { rev, data } = JSON.parse(await readBody(req, MAX_UPLOAD));
      return json(res, 200, { rev: await store.save(rev, data) });
    }
    if (pathname === '/api/files' && req.method === 'POST') {
      const body = await readBody(req, MAX_UPLOAD);
      return json(res, 200, { id: await store.addFile(body), size: body.length });
    }
    if (pathname === '/api/send' && req.method === 'POST') {
      const spec = JSON.parse(await readBody(req, MAX_UPLOAD));
      const abort = new AbortController();
      res.on('close', () => abort.abort()); // the user pressed Cancel
      try {
        return json(res, 200, await execute(spec, { readFile: store.readFile, signal: abort.signal }));
      } catch (e) {
        return json(res, 200, { error: e.message, code: e.code, redirects: e.redirects || [] });
      }
    }
    return json(res, 404, { error: 'Not found' });
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    const name = pathname === '/' ? '/index.html' : pathname;
    let body = await assets(name);
    if (!body) return json(res, 404, { error: 'Not found' });
    if (pathname === '/') body = body.toString().replace('__TERN_TOKEN__', store.token);
    res.writeHead(200, {
      'content-type': `${TYPES[path.extname(name)] || 'application/octet-stream'}; charset=utf-8`,
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      // This server can reach anything on your machine, so only answer pages it served:
      // the Host check stops DNS rebinding, the Origin check and token stop other websites.
      const port = server.address().port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      const { origin, host } = req.headers;
      if (!hosts.includes(host) || (origin && !hosts.some((h) => origin === `http://${h}`))) {
        return json(res, 403, { error: 'Forbidden' });
      }
      const { pathname } = new URL(req.url, 'http://localhost');
      await (pathname.startsWith('/api/') ? api(req, res, pathname) : serveStatic(req, res, pathname));
    } catch (e) {
      const status = e instanceof ConflictError ? 409 : e.status || (e instanceof SyntaxError ? 400 : 500);
      if (!res.headersSent && !res.destroyed) json(res, status, { error: e.message });
    }
  });

  return { server, token: store.token, instanceId: store.instanceId };
}
