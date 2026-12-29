import { newRequest, row, uid } from './lib/model.js';
import { buildRequest } from './lib/request.js';
import { looksLikeCurl, parseCurl } from './lib/curl.js';
import { detect, importCollection, importEnvironment } from './lib/postman.js';
import { looksSecret, runExtract } from './lib/extract.js';
import { data, load, touch, flush, hasUnsaved, api, activeEnv, activeTab, currentVars, findItem, allRequests, normalise } from './store.js';
import { confirmBox, h, select, toast } from './ui/dom.js';
import { setVarSource } from './ui/varinput.js';
import { renderEditor } from './ui/editor.js';
import { decodeBody, renderResponse } from './ui/response.js';
import { renderSidebar } from './ui/sidebar.js';
import { curlDialog, environmentsDialog, importDialog, palette, saveDialog } from './ui/dialogs.js';

const $ = (id) => document.getElementById(id);
const runtime = new Map(); // tab id -> {busy, abort, response, notes}; not persisted
const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);

// ---- rendering ----

const ctx = {
  refresh: () => renderSidebar($('sidebar'), ctx),
  openSaved,
  openRequest,
  send,
  save,
  copyCurl: () => curlDialog(activeTab().request),
  importCurl,
  changed() {
    const tab = activeTab();
    if (!tab.dirty) { tab.dirty = true; }
    renderTabs();
    touch();
  },
  get busy() { return !!runtime.get(data.activeTab)?.busy; },
};

function renderTabs() {
  const scroll = $('tabs').scrollLeft;
  $('tabs').replaceChildren(
    ...data.tabs.map((t) => h('div', {
      class: `tab${t.id === data.activeTab ? ' active' : ''}`, role: 'tab', tabIndex: 0,
      onclick: () => activate(t.id),
      onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) activate(t.id); },
      onauxclick: (e) => { if (e.button === 1) closeTab(t.id); },
    },
    h('span', { class: `method m-${t.request.method}` }, t.request.method.slice(0, 6)),
    h('span', { class: 'label' }, t.request.name === 'Untitled request' && t.request.url ? t.request.url : t.request.name),
    t.dirty && h('span', { class: 'dot', title: 'Unsaved changes' }, '●'),
    h('button', { class: 'ghost icon', title: 'Close', onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }, '×'))),
    h('button', { class: 'ghost icon tab-add', title: 'New request (Alt T)', onclick: () => openRequest(newRequest()) }, '+'));
  $('tabs').scrollLeft = scroll;
}

const renderPanes = () => {
  renderEditor($('editor'), activeTab(), ctx);
  renderResponse($('response'), runtime.get(data.activeTab));
};

function renderTop() {
  const options = [['', 'No environment'], ...data.environments.map((e) => [e.id, e.name])];
  const fresh = select(options, activeEnv()?.id || '', setEnv, { id: 'env-select', 'aria-label': 'Environment' });
  $('env-select').replaceWith(fresh);
  $('theme-select').value = data.ui.theme;
}

function applyLook() {
  const dark = data.ui.theme === 'dark' || (data.ui.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('workspace').classList.toggle('beside', data.ui.layout === 'beside');
}

function renderAll() {
  applyLook();
  renderTop();
  ctx.refresh();
  renderTabs();
  renderPanes();
}

// ---- tabs ----

function activate(id) {
  data.activeTab = id;
  touch();
  renderTabs();
  renderPanes();
  ctx.refresh();
}

function openRequest(request, savedId = null) {
  const tab = { id: uid(), savedId, dirty: false, request: normalise(request) };
  data.tabs.push(tab);
  activate(tab.id);
}

function openSaved(id) {
  const open = data.tabs.find((t) => t.savedId === id);
  if (open) return activate(open.id);
  openRequest(structuredClone(findItem(id).item), id);
}

async function closeTab(id) {
  const tab = data.tabs.find((t) => t.id === id);
  const worthKeeping = tab.dirty && (tab.savedId || tab.request.url);
  if (worthKeeping && !(await confirmBox(`Close "${tab.request.name}" without saving?`, 'Close'))) return;
  runtime.get(id)?.abort?.abort();
  runtime.delete(id);
  const i = data.tabs.indexOf(tab);
  data.tabs.splice(i, 1);
  if (data.activeTab === id) data.activeTab = data.tabs[Math.min(i, data.tabs.length - 1)]?.id ?? null;
  if (!data.tabs.length) openRequest(newRequest());
  else activate(data.activeTab);
}

async function save() {
  const tab = activeTab();
  if (!tab) return;
  const existing = tab.savedId && findItem(tab.savedId);
  if (existing) {
    existing.parent[existing.parent.indexOf(existing.item)] = { ...structuredClone(tab.request), id: tab.savedId };
  } else {
    const folder = await saveDialog(tab.request);
    if (!folder) return;
    const item = { ...structuredClone(tab.request), id: uid() };
    folder.items.push(item);
    tab.savedId = item.id;
    delete data.ui.collapsed[folder.id];
    data.ui.sidebar = 'collections';
  }
  tab.dirty = false;
  touch();
  ctx.refresh();
  renderTabs();
  renderEditor($('editor'), tab, ctx);
  toast('Saved');
}

// ---- sending ----

function applyExtract(request, response) {
  const results = runExtract(request.extract, response, decodeBody(response).text);
  if (!results.length) return [];
  let env = activeEnv();
  if (!env && results.some((r) => r.value !== undefined)) {
    env = data.environments[0] || { id: uid(), name: 'Default', variables: [] };
    if (!data.environments.length) data.environments.push(env);
    data.activeEnv = env.id;
  }
  return results.map(({ variable, value, error }) => {
    if (error) return { bad: true, text: `Extract ${variable}: ${error}` };
    const found = env.variables.find((v) => v.key === variable);
    if (found) Object.assign(found, { value, enabled: true });
    else env.variables.push(row(variable, value, { secret: looksSecret(variable) }));
    return { text: `Saved {{${variable}}} to ${env.name}` };
  });
}

async function send() {
  const tab = activeTab();
  if (!tab) return;
  const running = runtime.get(tab.id);
  if (running?.busy) return running.abort.abort();
  if (!tab.request.url.trim()) return toast('Enter a URL first', true);

  const request = structuredClone(tab.request);
  const { missing, basic, ...spec } = buildRequest(request, currentVars());
  const state = { busy: true, abort: new AbortController() };
  runtime.set(tab.id, state);
  const redraw = () => { if (data.activeTab === tab.id) renderPanes(); };
  redraw();

  let response = null;
  let error = null;
  try {
    response = await api('/api/send', { method: 'POST', body: spec, signal: state.abort.signal });
  } catch (e) {
    error = e.name === 'AbortError' ? 'Request cancelled' : e.status === 403 ? 'Reload the page to reconnect' : `Could not reach Tern: ${e.message}`;
  }
  const notes = missing.length ? [{ bad: true, text: `Undefined variables were sent as text: ${missing.join(', ')}` }] : [];
  const ok = response && !response.error;
  let extracted = [];
  if (ok) {
    try { extracted = applyExtract(request, response); } catch (e) { notes.push({ bad: true, text: `Extract failed: ${e.message}` }); }
  }
  notes.push(...extracted);
  if (ok && response.warning) notes.push({ text: response.warning });
  if (runtime.get(tab.id) !== state) return; // the tab was closed
  runtime.set(tab.id, { response, error, notes });

  data.history.unshift({ id: uid(), time: Date.now(), method: request.method, url: request.url, status: ok ? response.status : null, request });
  data.history.length = Math.min(data.history.length, 200);
  touch();
  if (data.ui.sidebar === 'history') ctx.refresh();
  if (extracted.length) renderTop();
  redraw();
}

// ---- import ----

function importCurl(text) {
  try {
    const { request, warnings } = parseCurl(text);
    const tab = activeTab();
    if (tab && !tab.savedId && !tab.request.url) {
      tab.request = request;
      tab.dirty = true;
      activate(tab.id);
    } else openRequest(request);
    toast(['Imported cURL command', ...warnings].join('\n'), warnings.length > 0);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

function importText(text) {
  const source = text.replace(/^\uFEFF/, '').trim();
  if (looksLikeCurl(source)) return importCurl(source);
  let json;
  try { json = JSON.parse(source); } catch {
    toast('This is not a cURL command or a JSON file', true);
    return false;
  }
  try {
    const kind = detect(json);
    if (kind === 'collection') {
      const { collection, environment, warnings } = importCollection(json);
      data.collections.push(collection);
      if (environment) {
        data.environments.push(environment);
        data.activeEnv ||= environment.id;
        warnings.push(`Collection variables are in the environment "${environment.name}"`);
      }
      data.ui.sidebar = 'collections';
      toast([`Imported collection "${collection.name}"`, ...warnings].join('\n'));
    } else if (kind === 'environment') {
      const env = importEnvironment(json);
      data.environments.push(env);
      data.activeEnv ||= env.id;
      toast(`Imported environment "${env.name}"`);
    } else {
      toast('This JSON is not a Postman v2.1 collection or environment', true);
      return false;
    }
  } catch (e) {
    toast(`Could not import: ${e.message}`, true);
    return false;
  }
  touch();
  renderAll();
  return true;
}

async function importFiles(files) {
  for (const file of files) importText(await file.text());
}

// ---- commands ----

function setEnv(id) {
  data.activeEnv = id || null;
  touch();
  renderTop();
  renderPanes();
}

function setTheme(theme) {
  data.ui.theme = theme;
  touch();
  applyLook();
  $('theme-select').value = theme;
}

function toggleLayout() {
  data.ui.layout = data.ui.layout === 'below' ? 'beside' : 'below';
  $('workspace').style.removeProperty('--split');
  touch();
  applyLook();
}

const openEnvironments = () => environmentsDialog(() => { renderTop(); renderPanes(); });
const openImport = () => importDialog(importText, importFiles);

function openPalette() {
  if (document.querySelector('dialog[open]')) return;
  const requests = [...allRequests()].map(({ item, path }) => ({
    method: item.method, label: item.name, hint: path.join(' / '), run: () => openSaved(item.id),
  }));
  palette([
    ...requests,
    { label: 'New request', run: () => openRequest(newRequest()) },
    ...[{ id: '', name: 'No environment' }, ...data.environments].map((e) => ({ label: `Switch environment: ${e.name}`, run: () => setEnv(e.id) })),
    { label: 'Edit environments', run: openEnvironments },
    { label: 'Import', run: openImport },
    { label: `Layout: response ${data.ui.layout === 'below' ? 'beside' : 'below'} the request`, run: toggleLayout },
    ...['light', 'dark', 'system'].map((t) => ({ label: `Theme: ${t}`, run: () => setTheme(t) })),
  ]);
}

// ---- wiring ----

function splitter() {
  $('splitter').addEventListener('pointerdown', (down) => {
    down.preventDefault();
    const bar = down.target;
    bar.setPointerCapture(down.pointerId);
    const move = (e) => {
      const box = $('workspace').getBoundingClientRect();
      const part = data.ui.layout === 'beside' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
      $('workspace').style.setProperty('--split', `${Math.min(80, Math.max(20, part * 100))}%`);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('lostpointercapture', () => bar.removeEventListener('pointermove', move), { once: true });
  });
}

function shortcuts(e) {
  const mod = mac ? e.metaKey : e.ctrlKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'k') { e.preventDefault(); openPalette(); return; }
  if (document.querySelector('dialog[open]')) return;
  if (mod && key === 'enter') { e.preventDefault(); send(); }
  else if (mod && key === 's') { e.preventDefault(); save(); }
  else if (e.altKey && e.code === 'KeyT') { e.preventDefault(); openRequest(newRequest()); }
  else if (e.altKey && e.code === 'KeyW' && data.activeTab) { e.preventDefault(); closeTab(data.activeTab); }
}

function dropImport() {
  let depth = 0;
  const isFiles = (e) => e.dataTransfer?.types.includes('Files');
  addEventListener('dragenter', (e) => { if (isFiles(e)) { depth++; $('drop-hint').hidden = false; } });
  addEventListener('dragleave', (e) => { if (isFiles(e) && --depth <= 0) $('drop-hint').hidden = true; });
  addEventListener('dragover', (e) => { if (isFiles(e)) e.preventDefault(); });
  addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('drop-hint').hidden = true;
    importFiles(e.dataTransfer.files);
  });
}

async function start() {
  try { await load(); } catch (e) {
    $('banner').textContent = `Could not load Tern's data: ${e.message}. Reload the page.`;
    $('banner').hidden = false;
    return;
  }
  setVarSource(currentVars);
  data.tabs.forEach((t) => normalise(t.request));
  if (!data.tabs.length) data.tabs.push({ id: uid(), savedId: null, dirty: false, request: newRequest() });
  if (!activeTab()) data.activeTab = data.tabs[0].id;

  $('palette-kbd').textContent = mac ? '⌘ K' : 'Ctrl K';
  $('btn-palette').onclick = openPalette;
  $('btn-env').onclick = openEnvironments;
  $('btn-import').onclick = openImport;
  $('btn-layout').onclick = toggleLayout;
  $('theme-select').onchange = (e) => setTheme(e.target.value);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyLook);
  addEventListener('keydown', shortcuts);
  addEventListener('pagehide', () => flush(true));
  addEventListener('beforeunload', (e) => { if (hasUnsaved()) { flush(true); e.preventDefault(); } });
  splitter();
  dropImport();
  renderAll();
}

start();
