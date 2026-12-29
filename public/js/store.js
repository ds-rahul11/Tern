import { defaultData, newRequest } from './lib/model.js';
import { varMap } from './lib/vars.js';
import { toast } from './ui/dom.js';

const token = document.querySelector('meta[name="tern-token"]').content;

export async function api(path, { method = 'GET', body, raw, signal, keepalive } = {}) {
  const res = await fetch(path, {
    method,
    signal,
    keepalive,
    headers: { 'x-tern-token': token },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const value = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw Object.assign(new Error(value.error || `HTTP ${res.status}`), { status: res.status });
  return value;
}

export let data = defaultData();
let rev = 0;
let timer = null;
let saving = false;
let pending = false;
let blocked = false;

export async function load() {
  const saved = await api('/api/state');
  rev = saved.rev;
  data = { ...defaultData(), ...saved.data };
  data.ui = { ...defaultData().ui, ...data.ui };
}

/** Save soon. Call after every change to `data`. */
export function touch() {
  pending = true;
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
}

export async function flush(keepalive = false) {
  clearTimeout(timer);
  if (saving || blocked || !pending) return;
  saving = true;
  pending = false;
  try {
    const body = JSON.stringify({ rev, data });
    // Browsers limit keepalive bodies to 64 KiB.
    ({ rev } = await api('/api/state', { method: 'PUT', raw: body, keepalive: keepalive && body.length < 30000 }));
  } catch (e) {
    pending = true;
    if (e.status === 409 || e.status === 403) {
      blocked = true;
      const banner = document.getElementById('banner');
      banner.textContent = e.status === 409
        ? 'Tern was changed in another window. Reload this page; changes made here since then are not saved.'
        : 'Tern was restarted with new data. Reload this page.';
      banner.hidden = false;
    } else toast(`Could not save: ${e.message}. Is Tern still running?`, true);
  } finally {
    saving = false;
    if (pending && !blocked) timer = setTimeout(flush, 1500);
  }
}

export const hasUnsaved = () => pending || saving;

export const activeEnv = () => data.environments.find((e) => e.id === data.activeEnv) || null;
export const currentVars = () => varMap(activeEnv());
export const activeTab = () => data.tabs.find((t) => t.id === data.activeTab) || null;

/** Find an item in the collection tree: {item, parent: array, path: names}. */
export function findItem(id, list = data.collections, path = []) {
  for (const item of list) {
    if (item.id === id) return { item, parent: list, path };
    if (item.items) {
      const found = findItem(id, item.items, [...path, item.name]);
      if (found) return found;
    }
  }
  return null;
}

export function* allRequests(list = data.collections, path = []) {
  for (const item of list) {
    if (item.items) yield* allRequests(item.items, [...path, item.name]);
    else yield { item, path };
  }
}

/** Fill in fields that imported or older data may not have. */
export function normalise(request) {
  const base = newRequest();
  for (const key of ['body', 'auth', 'settings']) request[key] = { ...base[key], ...request[key] };
  return Object.assign(request, { ...base, ...request });
}
