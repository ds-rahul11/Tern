import { substitute } from './vars.js';

/** Split a URL into [base, query, hash] without decoding anything. */
export function splitUrl(url) {
  let rest = url;
  let hash = '';
  // A "#" inside {{ }} is part of a variable name, not a fragment.
  const h = rest.replace(/\{\{[^{}]*\}\}/g, (m) => 'x'.repeat(m.length)).indexOf('#');
  if (h >= 0) [rest, hash] = [rest.slice(0, h), rest.slice(h)];
  const q = rest.replace(/\{\{[^{}]*\}\}/g, (m) => 'x'.repeat(m.length)).indexOf('?');
  return q < 0 ? [rest, null, hash] : [rest.slice(0, q), rest.slice(q + 1), hash];
}

export function parseQuery(query) {
  if (!query) return [];
  return query.split('&').filter(Boolean).map((part) => {
    const eq = part.indexOf('=');
    return eq < 0
      ? { key: part, value: '', enabled: true, bare: true }
      : { key: part.slice(0, eq), value: part.slice(eq + 1), enabled: true };
  });
}

/** The URL was edited: take the enabled params from it, keep disabled rows. */
export function paramsFromUrl(url, previous = []) {
  const [, query] = splitUrl(url);
  return [...parseQuery(query), ...previous.filter((p) => p.enabled === false)];
}

/** The params table was edited: rewrite the query part of the URL. */
export function urlFromParams(url, params) {
  const [base, , hash] = splitUrl(url);
  const query = params
    .filter((p) => p.enabled !== false && (p.key || p.value))
    .map((p) => {
      const key = p.key.replace(/[&#=]/g, encodeURIComponent);
      const value = p.value.replace(/[&#]/g, encodeURIComponent);
      return p.bare && !value ? key : `${key}=${value}`;
    })
    .join('&');
  return base + (query ? `?${query}` : '') + hash;
}

/** Percent-encode what is not allowed in a query, leaving existing %XX escapes alone. */
export function encodeQueryPart(s, isKey = false) {
  const unsafe = /%(?![0-9a-fA-F]{2})|[^A-Za-z0-9\-._~!$'()*+,;:@/?=%]/gu;
  const out = s.toWellFormed ? s.toWellFormed() : s;
  const encoded = out.replace(unsafe, (c) => encodeURIComponent(c));
  return isKey ? encoded.replace(/=/g, '%3D') : encoded;
}

export function base64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

const CONTENT_TYPES = { json: 'application/json', text: 'text/plain; charset=utf-8', xml: 'application/xml' };

/**
 * Turn an editable request into what goes on the wire.
 * Returns {method, url, headers, body, settings, sensitiveHeaders, basic, missing}.
 */
export function buildRequest(request, vars, { onSecret } = {}) {
  const missing = new Set();
  const sub = (s) => substitute(s, vars, { missing, onSecret });
  const active = (rows) => (rows || []).filter((r) => r.enabled !== false && r.key);

  const [rawBase] = splitUrl(request.url.trim());
  let url = sub(rawBase);
  if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`;

  const query = (request.params || [])
    .filter((p) => p.enabled !== false && (p.key || p.value))
    .map((p) => {
      const key = encodeQueryPart(sub(p.key), true);
      const value = encodeQueryPart(sub(p.value));
      return p.bare && !value ? key : `${key}=${value}`;
    });

  const headers = active(request.headers).map((h) => [sub(h.key).trim(), sub(h.value)]);
  const has = (name) => headers.some(([k]) => k.toLowerCase() === name.toLowerCase());
  const sensitiveHeaders = [];
  let basic = null;

  const auth = request.auth || { type: 'none' };
  if (auth.type === 'bearer' && auth.token && !has('authorization')) {
    headers.push(['Authorization', `Bearer ${sub(auth.token)}`]);
  } else if (auth.type === 'basic' && (auth.username || auth.password) && !has('authorization')) {
    basic = { username: sub(auth.username), password: sub(auth.password) };
    headers.push(['Authorization', `Basic ${base64(`${basic.username}:${basic.password}`)}`]);
  } else if (auth.type === 'apikey' && auth.key) {
    const key = sub(auth.key);
    if (auth.in === 'query') {
      query.push(`${encodeQueryPart(key, true)}=${encodeQueryPart(sub(auth.value))}`);
    } else if (!has(key)) {
      headers.push([key, sub(auth.value)]);
      sensitiveHeaders.push(key);
    }
  }
  if (query.length) url += (url.includes('?') ? '&' : '?') + query.join('&');

  const b = request.body || { type: 'none' };
  let body = { kind: 'none' };
  if (CONTENT_TYPES[b.type]) {
    body = { kind: 'text', text: sub(b[b.type]), contentType: CONTENT_TYPES[b.type] };
  } else if (b.type === 'urlencoded') {
    body = { kind: 'urlencoded', fields: active(b.urlencoded).map((f) => [sub(f.key), sub(f.value)]) };
  } else if (b.type === 'multipart') {
    body = {
      kind: 'multipart',
      parts: active(b.multipart).map((f) =>
        f.kind === 'file'
          ? { name: sub(f.key), fileId: f.file?.id ?? '', fileName: f.file?.name, contentType: f.file?.type }
          : { name: sub(f.key), value: sub(f.value) }),
    };
  } else if (b.type === 'file' && b.file) {
    body = { kind: 'file', fileId: b.file.id, fileName: b.file.name, contentType: b.file.type };
  }

  const s = request.settings || {};
  return {
    method: request.method,
    url,
    headers,
    body,
    sensitiveHeaders,
    basic,
    settings: {
      timeout: Math.max(0, Number(s.timeout ?? 30)) * 1000,
      maxRedirects: Math.max(0, Number(s.maxRedirects ?? 10)),
      verifyTls: s.verifyTls !== false,
    },
    missing: [...missing],
  };
}
