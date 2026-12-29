export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const row = (key = '', value = '', extra = {}) => ({ key, value, enabled: true, ...extra });

export function newRequest(overrides = {}) {
  return {
    id: uid(),
    type: 'request',
    name: 'Untitled request',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { type: 'none', json: '', text: '', xml: '', urlencoded: [], multipart: [], file: null },
    auth: { type: 'none', username: '', password: '', token: '', key: '', value: '', in: 'header' },
    settings: { timeout: 30, maxRedirects: 10, verifyTls: true },
    extract: [],
    ...overrides,
  };
}

export const newFolder = (name) => ({ id: uid(), type: 'folder', name, items: [] });

export function defaultData() {
  return {
    collections: [],
    environments: [],
    activeEnv: null,
    history: [],
    tabs: [],
    activeTab: null,
    ui: { theme: 'system', layout: 'below', sidebar: 'collections', collapsed: {} },
  };
}
