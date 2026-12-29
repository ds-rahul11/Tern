import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createServer } from '../server/app.js';

let app, target, other, dir, base, url, otherUrl;

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

function handler(req, res) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString();
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/login') {
      res.writeHead(302, { location: '/echo', 'set-cookie': 'sid=1; Path=/; HttpOnly' });
      return res.end();
    }
    if (u.pathname === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    if (u.pathname === '/away') { res.writeHead(307, { location: `${otherUrl}/echo` }); return res.end(); }
    if (u.pathname === '/slow') return;
    if (u.pathname === '/gzip') {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      return res.end(zlib.gzipSync('hello'.repeat(100)));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
  });
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tern-test-'));
  app = await createServer({ dataDir: dir });
  base = `http://127.0.0.1:${await listen(app.server)}`;
  target = http.createServer(handler);
  other = http.createServer(handler);
  url = `http://localhost:${await listen(target)}`;
  otherUrl = `http://127.0.0.1:${await listen(other)}`;
});
after(async () => {
  for (const s of [app.server, target, other]) { s.closeAllConnections(); s.close(); }
  await fs.rm(dir, { recursive: true, force: true });
});

const call = (p, init = {}) => fetch(base + p, { ...init, headers: { 'x-tern-token': app.token, ...init.headers } });
const send = async (spec) => (await call('/api/send', { method: 'POST', body: JSON.stringify(spec) })).json();
const echo = (r) => JSON.parse(Buffer.from(r.body, 'base64'));

test('rejects other origins, hosts and missing tokens', async () => {
  assert.equal((await fetch(`${base}/api/state`)).status, 403);
  assert.equal((await call('/api/state', { headers: { origin: 'http://evil.example' } })).status, 403);
  const status = await new Promise((resolve) => {
    http.get(`${base}/`, { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
  });
  assert.equal(status, 403);
  assert.ok((await (await fetch(base)).text()).includes(app.token));
});

test('static files cannot escape the public folder', async () => {
  for (const p of ['/..%2fpackage.json', '/%2e%2e/server/app.js']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('saves state and detects conflicting writes', async () => {
  const { rev } = await (await call('/api/state')).json();
  const put = () => call('/api/state', { method: 'PUT', body: JSON.stringify({ rev, data: { a: 1 } }) });
  assert.equal((await put()).status, 200);
  assert.equal((await put()).status, 409);
  assert.deepEqual((await (await call('/api/state')).json()).data, { a: 1 });
});

test('sends multipart and file bodies', async () => {
  const { id } = await (await call('/api/files', { method: 'POST', body: 'FILEDATA' })).json();
  const multi = echo(await send({ method: 'POST', url: `${url}/echo`, body: { kind: 'multipart', parts: [{ name: 't', value: 'v' }, { name: 'f', fileId: id, fileName: 'a.txt' }] } }));
  assert.match(multi.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(multi.body, /name="f"; filename="a.txt"[\s\S]*FILEDATA/);
  const file = echo(await send({ method: 'PUT', url: `${url}/echo`, body: { kind: 'file', fileId: id } }));
  assert.equal(file.body, 'FILEDATA');
  const form = echo(await send({ method: 'POST', url: `${url}/echo`, body: { kind: 'urlencoded', fields: [['a', 'b c']] } }));
  assert.equal(form.body, 'a=b+c');
  assert.match((await send({ url, body: { kind: 'file', fileId: '../../etc/passwd' } })).error, /Invalid file id/);
});

test('follows redirects, carrying cookies and switching to GET', async () => {
  const r = await send({ method: 'POST', url: `${url}/login`, body: { kind: 'text', text: 'x', contentType: 'text/plain' } });
  assert.equal(r.redirects.length, 1);
  assert.equal(echo(r).method, 'GET');
  assert.equal(echo(r).headers.cookie, 'sid=1');
  assert.equal(r.cookies[0].httpOnly, true);
});

test('drops credentials when redirected to another origin', async () => {
  const r = await send({ url: `${url}/away`, headers: [['Authorization', 'x'], ['X-Key', 'k'], ['X-Ok', 'y']], sensitiveHeaders: ['X-Key'] });
  const h = echo(r).headers;
  assert.deepEqual([h.authorization, h['x-key'], h['x-ok']], [undefined, undefined, 'y']);
});

test('redirect limit, timeout, gzip and connection errors', async () => {
  const loop = await send({ url: `${url}/loop`, settings: { maxRedirects: 2 } });
  assert.equal(loop.status, 302);
  assert.match(loop.warning, /after 2 redirects/);
  assert.match((await send({ url: `${url}/slow`, settings: { timeout: 200 } })).error, /Timed out/);
  const gz = await send({ url: `${url}/gzip` });
  assert.equal(gz.size, 500);
  assert.ok(gz.wireSize < 500);
  assert.ok((await send({ url: 'http://127.0.0.1:1/' })).error);
  assert.match((await send({ url: 'ftp://x' })).error, /Unsupported protocol/);
});
