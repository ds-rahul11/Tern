import { newRequest, newFolder, row, uid } from './model.js';
import { paramsFromUrl, splitUrl, urlFromParams } from './request.js';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const text = (v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export function detect(json) {
  if (json?.info && Array.isArray(json.item)) return 'collection';
  if (Array.isArray(json?.values) && typeof json.name === 'string') return 'environment';
  return null;
}

// Postman stores auth parameters as [{key,value}] (v2.1) or as an object (v2.0).
function authParams(auth) {
  const p = auth[auth.type];
  return Array.isArray(p) ? Object.fromEntries(p.map((x) => [x.key, text(x.value)])) : p || {};
}

function importAuth(auth, warnings) {
  const out = newRequest().auth;
  if (!auth || auth.type === 'noauth') return out;
  const p = authParams(auth);
  if (auth.type === 'basic') Object.assign(out, { type: 'basic', username: text(p.username), password: text(p.password) });
  else if (auth.type === 'bearer') Object.assign(out, { type: 'bearer', token: text(p.token) });
  else if (auth.type === 'apikey') {
    Object.assign(out, { type: 'apikey', key: text(p.key), value: text(p.value), in: p.in === 'query' ? 'query' : 'header' });
  } else warnings.add(`Auth type "${auth.type}" is not supported`);
  return out;
}

const rows = (list) => (list || []).map((x) => row(text(x.key), text(x.value), { enabled: !x.disabled }));

function importUrl(url) {
  if (!url) return { url: '', params: [] };
  if (typeof url === 'string') return { url, params: paramsFromUrl(url) };
  let raw = url.raw;
  if (!raw) {
    const host = [].concat(url.host || []).join('.');
    const path = [].concat(url.path || []).map((p) => (typeof p === 'string' ? p : p.value)).join('/');
    raw = `${url.protocol ? `${url.protocol}://` : ''}${host}${url.port ? `:${url.port}` : ''}${path ? `/${path}` : ''}`;
  }
  // Fill in path variables such as /users/:id when the collection gives a value.
  const [base, query, hash] = splitUrl(raw);
  let path = base;
  for (const v of url.variable || []) {
    if (v.key && v.value) path = path.replace(new RegExp(`/:${v.key.replace(/[^\w-]/g, '')}(?=/|$)`, 'g'), () => `/${text(v.value)}`);
  }
  raw = path + (query === null ? '' : `?${query}`) + hash;
  if (!url.query) return { url: raw, params: paramsFromUrl(raw) };
  const params = rows(url.query);
  return { url: urlFromParams(raw, params), params };
}

function importBody(body, headers, warnings) {
  const out = newRequest().body;
  if (!body || body.disabled) return out;
  if (body.mode === 'raw') {
    const type = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value || '';
    const lang = body.options?.raw?.language || (/json/i.test(type) ? 'json' : /xml/i.test(type) ? 'xml' : 'text');
    out.type = lang === 'json' || lang === 'xml' ? lang : 'text';
    out[out.type] = text(body.raw);
  } else if (body.mode === 'urlencoded') {
    out.type = 'urlencoded';
    out.urlencoded = rows(body.urlencoded);
  } else if (body.mode === 'formdata') {
    out.type = 'multipart';
    out.multipart = (body.formdata || []).map((f) => {
      if (f.type === 'file') warnings.add('Files are not stored in Postman exports; choose them again');
      return row(text(f.key), f.type === 'file' ? '' : text(f.value), { enabled: !f.disabled, kind: f.type === 'file' ? 'file' : 'text', file: null });
    });
  } else if (body.mode === 'file') {
    out.type = 'file';
    warnings.add('Files are not stored in Postman exports; choose them again');
  } else if (body.mode === 'graphql') {
    let variables = {};
    try { variables = JSON.parse(body.graphql?.variables || '{}'); } catch { warnings.add('Invalid GraphQL variables were dropped'); }
    out.type = 'json';
    out.json = JSON.stringify({ query: body.graphql?.query || '', variables }, null, 2);
  }
  return out;
}

function importItem(item, inherited, warnings) {
  if (item.event?.length) warnings.add('Pre-request and test scripts are not supported');
  if (Array.isArray(item.item)) {
    const folder = newFolder(item.name || 'Folder');
    folder.items = item.item.map((i) => importItem(i, item.auth || inherited, warnings));
    return folder;
  }
  const r = typeof item.request === 'string' ? { url: item.request } : item.request || {};
  const headers = typeof r.header === 'string' ? [] : rows(r.header);
  const tern = r._tern || {};
  const req = newRequest({
    name: item.name || 'Request',
    method: (r.method || 'GET').toUpperCase(),
    ...importUrl(r.url),
    headers,
    body: importBody(r.body, headers, warnings),
    auth: importAuth(r.auth || inherited, warnings),
  });
  if (item.protocolProfileBehavior?.followRedirects === false) req.settings.maxRedirects = 0;
  if (item.protocolProfileBehavior?.strictSSL === false) req.settings.verifyTls = false;
  Object.assign(req.settings, tern.settings);
  req.extract = tern.extract || [];
  return req;
}

/** Returns {collection, environment|null, warnings}. */
export function importCollection(json) {
  const warnings = new Set();
  const name = json.info?.name || 'Imported collection';
  if (json.event?.length) warnings.add('Pre-request and test scripts are not supported');
  const collection = newFolder(name);
  collection.items = json.item.map((i) => importItem(i, json.auth, warnings));
  let environment = null;
  if (json.variable?.length) {
    environment = {
      id: uid(),
      name: `${name} variables`,
      variables: json.variable.map((v) => row(text(v.key ?? v.id), text(v.value), { enabled: !v.disabled, secret: v.type === 'secret' })),
    };
  }
  return { collection, environment, warnings: [...warnings] };
}

export function importEnvironment(json) {
  return {
    id: uid(),
    name: json.name || 'Imported environment',
    variables: json.values.map((v) => row(text(v.key), text(v.value), { enabled: v.enabled !== false, secret: v.type === 'secret' })),
  };
}

const kv = (list) => (list || []).filter((r) => r.key || r.value)
  .map((r) => ({ key: r.key, value: r.value, ...(r.enabled === false && { disabled: true }) }));

function exportAuth(a) {
  const list = (o) => Object.entries(o).map(([key, value]) => ({ key, value, type: 'string' }));
  if (a.type === 'basic') return { type: 'basic', basic: list({ username: a.username, password: a.password }) };
  if (a.type === 'bearer') return { type: 'bearer', bearer: list({ token: a.token }) };
  if (a.type === 'apikey') return { type: 'apikey', apikey: list({ key: a.key, value: a.value, in: a.in }) };
  return { type: 'noauth' };
}

function exportUrl(req) {
  const [base] = splitUrl(req.url);
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/]*)(\/.*)?$/i.exec(base);
  const host = m?.[2] || '';
  const port = /:(\d+)$/.exec(host)?.[1];
  return {
    raw: req.url,
    ...(m?.[1] && { protocol: m[1] }),
    host: (port ? host.slice(0, -port.length - 1) : host).split('.'),
    ...(port && { port }),
    ...(m?.[3] && { path: m[3].slice(1).split('/') }),
    ...(req.params.length && { query: kv(req.params) }),
  };
}

function exportBody(b) {
  if (['json', 'text', 'xml'].includes(b.type)) return { mode: 'raw', raw: b[b.type], options: { raw: { language: b.type } } };
  if (b.type === 'urlencoded') return { mode: 'urlencoded', urlencoded: kv(b.urlencoded) };
  if (b.type === 'multipart') {
    return {
      mode: 'formdata',
      formdata: b.multipart.filter((f) => f.key).map((f) => ({
        key: f.key,
        ...(f.kind === 'file' ? { type: 'file', src: f.file?.name ?? '' } : { type: 'text', value: f.value }),
        ...(f.enabled === false && { disabled: true }),
      })),
    };
  }
  if (b.type === 'file') return { mode: 'file', file: { src: b.file?.name ?? '' } };
  return undefined;
}

function exportItem(item) {
  if (item.type === 'folder') return { name: item.name, item: item.items.map(exportItem) };
  const behaviour = {
    ...(item.settings.maxRedirects === 0 && { followRedirects: false }),
    ...(item.settings.verifyTls === false && { strictSSL: false }),
  };
  return {
    name: item.name,
    ...(Object.keys(behaviour).length && { protocolProfileBehavior: behaviour }),
    request: {
      method: item.method,
      header: kv(item.headers),
      url: exportUrl(item),
      auth: exportAuth(item.auth),
      body: exportBody(item.body),
      // Tern-only settings; Postman ignores them.
      _tern: { settings: item.settings, extract: item.extract },
    },
    response: [],
  };
}

export function exportCollection(folder) {
  return { info: { _postman_id: globalThis.crypto?.randomUUID?.() ?? uid(), name: folder.name, schema: SCHEMA }, item: folder.items.map(exportItem) };
}

export function exportEnvironment(env) {
  return {
    id: globalThis.crypto?.randomUUID?.() ?? uid(),
    name: env.name,
    values: env.variables.filter((v) => v.key).map((v) => ({
      key: v.key,
      value: v.secret ? '' : v.value, // secret values never leave Tern
      type: v.secret ? 'secret' : 'default',
      enabled: v.enabled !== false,
    })),
    _postman_variable_scope: 'environment',
  };
}

