import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const MAX_RESPONSE = 50 * 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const decoders = {
  gzip: promisify(zlib.gunzip),
  'x-gzip': promisify(zlib.gunzip),
  br: promisify(zlib.brotliDecompress),
  deflate: async (buf, o) => {
    // Some servers send raw deflate without the zlib header.
    try { return await promisify(zlib.inflate)(buf, o); } catch { return promisify(zlib.inflateRaw)(buf, o); }
  },
  ...(zlib.zstdDecompress && { zstd: promisify(zlib.zstdDecompress) }),
};

const find = (headers, name) => headers.findIndex(([k]) => k.toLowerCase() === name);
const quote = (s) => String(s).replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');

async function buildBody(body, readFile) {
  if (!body || body.kind === 'none') return {};
  if (body.kind === 'text') return { data: Buffer.from(body.text, 'utf8'), type: body.contentType };
  if (body.kind === 'urlencoded') {
    return {
      data: Buffer.from(new URLSearchParams(body.fields).toString()),
      type: 'application/x-www-form-urlencoded',
    };
  }
  if (body.kind === 'file') {
    return { data: await readFile(body.fileId), type: body.contentType || 'application/octet-stream' };
  }
  if (body.kind === 'multipart') {
    const boundary = `----tern${randomBytes(12).toString('hex')}`;
    const parts = [];
    for (const p of body.parts) {
      let head = `--${boundary}\r\nContent-Disposition: form-data; name="${quote(p.name)}"`;
      let content;
      if (p.fileId !== undefined) {
        head += `; filename="${quote(p.fileName || 'file')}"`;
        head += `\r\nContent-Type: ${quote(p.contentType || 'application/octet-stream')}`;
        content = await readFile(p.fileId);
      } else {
        if (p.contentType) head += `\r\nContent-Type: ${quote(p.contentType)}`;
        content = Buffer.from(p.value ?? '', 'utf8');
      }
      parts.push(Buffer.from(`${head}\r\n\r\n`), content, Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return { data: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
  }
  throw new Error(`Unknown body type: ${body.kind}`);
}

/** One request, one response, no redirects. */
function exchange(url, method, headers, data, { verifyTls, signal }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const start = performance.now();
    const marks = {};
    const mark = (name) => (marks[name] = performance.now() - start);

    const flat = headers.flat();
    if (find(headers, 'host') < 0) flat.unshift('Host', url.host);
    const req = lib.request(url, {
      method,
      headers: flat,
      agent: false,
      rejectUnauthorized: verifyTls,
      autoSelectFamily: true,
      signal,
    });
    req.on('socket', (socket) => {
      socket.once('lookup', () => mark('dns'));
      socket.once('connect', () => mark('connect'));
      socket.once('secureConnect', () => mark('tls'));
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      reject(new Error('The server switched protocols (WebSocket is not supported)'));
    });
    req.on('response', (res) => {
      mark('firstByte');
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_RESPONSE) req.destroy(new Error('Response is larger than 50 MB'));
        else chunks.push(c);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('The connection closed before the response was complete')));
      res.on('end', () => {
        mark('total');
        const pairs = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
        resolve({
          status: res.statusCode,
          statusText: res.statusMessage,
          httpVersion: res.httpVersion,
          headers: pairs,
          raw: Buffer.concat(chunks),
          marks,
        });
      });
    });
    req.end(data);
  });
}

export function parseSetCookie(line) {
  const [pair, ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  if (eq < 1) return null;
  const cookie = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() };
  for (const attr of attrs) {
    const [k, ...v] = attr.split('=');
    const key = k.trim().toLowerCase();
    if (['domain', 'path', 'expires', 'max-age', 'samesite'].includes(key)) cookie[key] = v.join('=').trim();
    else if (key === 'secure') cookie.secure = true;
    else if (key === 'httponly') cookie.httpOnly = true;
  }
  return cookie;
}

async function decode(raw, headers) {
  const i = find(headers, 'content-encoding');
  if (i < 0 || !raw.length) return { body: raw };
  let body = raw;
  for (const enc of headers[i][1].split(',').map((s) => s.trim().toLowerCase()).reverse()) {
    if (enc === 'identity') continue;
    if (!decoders[enc]) return { body: raw, warning: `Cannot decode "${enc}" content; showing raw bytes` };
    try { body = await decoders[enc](body, { maxOutputLength: MAX_RESPONSE }); } catch (e) {
      return { body: raw, warning: `Could not decompress the response: ${e.message}` };
    }
  }
  return { body };
}

export async function execute(spec, { readFile, signal: cancel } = {}) {
  const timeout = Number(spec.settings?.timeout ?? 30000);
  const maxRedirects = Number(spec.settings?.maxRedirects ?? 10);
  const verifyTls = spec.settings?.verifyTls !== false;
  const timer = timeout > 0 ? AbortSignal.timeout(Math.min(timeout, 2 ** 31 - 1)) : null;
  const signals = [cancel, timer].filter(Boolean);
  const signal = signals.length ? anySignal(signals) : undefined;

  let url;
  try { url = new URL(spec.url); } catch { throw new Error(`Invalid URL: ${spec.url}`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`Unsupported protocol: ${url.protocol}`);

  let method = (spec.method || 'GET').toUpperCase();
  let headers = (spec.headers || []).map(([k, v]) => [String(k), String(v)]);
  const redirects = [];
  const cookies = [];
  const jar = new Map(); // cookies set during this redirect chain, per host
  const began = performance.now();

  try {
    if (url.username || url.password) {
      if (find(headers, 'authorization') < 0) {
        const pair = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
        headers.push(['Authorization', `Basic ${Buffer.from(pair).toString('base64')}`]);
      }
      url.username = url.password = '';
    }
    let { data, type } = await buildBody(spec.body, readFile);
    const defaults = [['User-Agent', 'Tern/1.0'], ['Accept', '*/*'], ['Accept-Encoding', 'gzip, deflate, br']];
    for (const [k, v] of defaults) if (find(headers, k.toLowerCase()) < 0) headers.push([k, v]);
    if (data && type) {
      const i = find(headers, 'content-type');
      // A multipart body only parses with the boundary we generated.
      if (i < 0) headers.push(['Content-Type', type]);
      else if (spec.body.kind === 'multipart') headers[i] = ['Content-Type', type];
    }
    if (find(headers, 'content-length') < 0 && find(headers, 'transfer-encoding') < 0) {
      if (data) headers.push(['Content-Length', String(data.length)]);
      else if (['POST', 'PUT', 'PATCH'].includes(method)) headers.push(['Content-Length', '0']);
    }

    for (;;) {
      const sent = headers.map((h) => [...h]);
      const jarred = jar.get(url.host);
      if (jarred?.size) {
        const added = [...jarred].map(([k, v]) => `${k}=${v}`).join('; ');
        const i = find(sent, 'cookie');
        if (i < 0) sent.push(['Cookie', added]);
        else sent[i] = ['Cookie', `${sent[i][1]}; ${added}`];
      }
      const res = await exchange(url, method, sent, data, { verifyTls, signal });
      for (const [k, v] of res.headers) {
        if (k.toLowerCase() !== 'set-cookie') continue;
        const c = parseSetCookie(v);
        if (!c) continue;
        cookies.push(c);
        if (!jar.has(url.host)) jar.set(url.host, new Map());
        jar.get(url.host).set(c.name, c.value);
      }

      const li = find(res.headers, 'location');
      const follow = REDIRECTS.has(res.status) && li >= 0 && maxRedirects > 0 && redirects.length < maxRedirects;
      if (!follow) {
        const { body, warning } = await decode(res.raw, res.headers);
        const limitHit = REDIRECTS.has(res.status) && li >= 0 && maxRedirects > 0;
        return {
          status: res.status,
          statusText: res.statusText,
          httpVersion: res.httpVersion,
          headers: res.headers,
          cookies,
          body: body.toString('base64'),
          size: body.length,
          wireSize: res.raw.length,
          timing: { ...res.marks, elapsed: performance.now() - began },
          redirects,
          url: url.href,
          request: { method, url: url.href, headers: sent },
          warning: limitHit ? `Stopped after ${maxRedirects} redirects` : warning,
        };
      }

      // Node exposes header bytes as latin1; Location is often UTF-8.
      const next = new URL(Buffer.from(res.headers[li][1], 'latin1').toString('utf8'), url);
      if (!['http:', 'https:'].includes(next.protocol)) throw new Error(`Redirect to unsupported URL: ${next.href}`);
      redirects.push({ status: res.status, method, url: url.href, location: next.href });

      const dropBody = (res.status === 303 && method !== 'HEAD') || ([301, 302].includes(res.status) && method === 'POST');
      if (dropBody) {
        method = 'GET';
        data = undefined;
        headers = headers.filter(([k]) => !/^(content-|transfer-encoding$)/i.test(k));
      }
      if (next.origin !== url.origin) {
        const secret = new Set(['authorization', 'cookie', 'proxy-authorization', ...(spec.sensitiveHeaders || [])].map((s) => s.toLowerCase()));
        headers = headers.filter(([k]) => !secret.has(k.toLowerCase()) && k.toLowerCase() !== 'host');
      }
      url = next;
    }
  } catch (e) {
    const error = new Error(explain(e, { timer, cancel, timeout }));
    error.code = e.code;
    error.redirects = redirects;
    throw error;
  }
}

function anySignal(signals) {
  if (AbortSignal.any) return AbortSignal.any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) c.abort(s.reason);
    else s.addEventListener('abort', () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

function explain(e, { timer, cancel, timeout }) {
  if (cancel?.aborted) return 'Request cancelled';
  if (timer?.aborted) return `Timed out after ${timeout / 1000} s`;
  const tls = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(e.code || '');
  if (tls) return `TLS certificate problem: ${e.message}. Turn off "Verify TLS certificates" in Settings to send anyway.`;
  // Happy-eyeballs failures arrive as an AggregateError with an empty message.
  return e.message || e.errors?.map((x) => x.message).join('; ') || e.code || 'Request failed';
}
