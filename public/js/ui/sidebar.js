import { newFolder, newRequest, uid } from '../lib/model.js';
import { exportCollection } from '../lib/postman.js';
import { data, findItem, touch, activeTab } from '../store.js';
import { ask, confirmBox, download, h, menu } from './dom.js';

let filter = '';

function clone(item) {
  const copy = structuredClone(item);
  (function renew(i) { i.id = uid(); i.items?.forEach(renew); })(copy);
  return copy;
}

const contains = (folder, id) => folder.items?.some((i) => i.id === id || contains(i, id));

function move(id, targetId) {
  const from = findItem(id);
  const to = findItem(targetId);
  if (!from || !to || id === targetId || contains(from.item, targetId)) return false;
  // Only folders may sit at the top level.
  if (to.item.type !== 'folder' && to.parent === data.collections) return false;
  from.parent.splice(from.parent.indexOf(from.item), 1);
  if (to.item.type === 'folder') to.item.items.push(from.item);
  else to.parent.splice(to.parent.indexOf(to.item), 0, from.item);
  return true;
}

function itemMenu(anchor, item, top, ctx) {
  const done = () => { touch(); ctx.refresh(); };
  const open = (i) => { delete data.ui.collapsed[i.id]; };
  const rename = async () => {
    const name = await ask('Rename', item.name);
    if (!name) return;
    item.name = name;
    for (const t of data.tabs) if (t.savedId === item.id) t.request.name = name;
    done();
  };
  const remove = async () => {
    if (!(await confirmBox(`Delete "${item.name}"${item.items?.length ? ' and everything in it' : ''}?`))) return;
    const found = findItem(item.id);
    found.parent.splice(found.parent.indexOf(item), 1);
    for (const t of data.tabs) if (t.savedId && !findItem(t.savedId)) { t.savedId = null; t.dirty = true; }
    done();
  };
  const duplicate = () => {
    const { parent } = findItem(item.id);
    const copy = clone(item);
    copy.name += ' copy';
    parent.splice(parent.indexOf(item) + 1, 0, copy);
    done();
  };
  menu(anchor, item.type === 'folder'
    ? [
        ['Add request', () => { const r = newRequest(); item.items.push(r); open(item); done(); ctx.openSaved(r.id); }],
        ['Add folder', async () => {
          const name = await ask('Folder name', 'New folder');
          if (name) { item.items.push(newFolder(name)); open(item); done(); }
        }],
        ['Rename', rename],
        ['Duplicate', duplicate],
        top && ['Export (Postman v2.1)', () => download(`${item.name}.postman_collection.json`, JSON.stringify(exportCollection(item), null, 2))],
        ['Delete', remove],
      ]
    : [['Rename', rename], ['Duplicate', duplicate], ['Delete', remove]]);
}

function node(item, depth, ctx) {
  const folder = item.type === 'folder';
  const open = folder && (filter || !data.ui.collapsed[item.id]);
  const activate = () => {
    if (!folder) return ctx.openSaved(item.id);
    if (data.ui.collapsed[item.id]) delete data.ui.collapsed[item.id];
    else data.ui.collapsed[item.id] = true;
    touch();
    ctx.refresh();
  };
  const more = h('button', {
    class: 'ghost icon more', title: 'Actions', 'aria-label': `Actions for ${item.name}`,
    onclick: (e) => { e.stopPropagation(); itemMenu(more, item, depth === 0, ctx); },
  }, '⋯');
  const el = h('div', {
    class: `node${activeTab()?.savedId === item.id ? ' active' : ''}`, tabIndex: 0, draggable: true,
    onclick: activate,
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === el) activate(); },
    oncontextmenu: (e) => { e.preventDefault(); itemMenu(more, item, depth === 0, ctx); },
    ondragstart: (e) => e.dataTransfer.setData('application/x-tern-item', item.id),
    ondragover: (e) => {
      if (!e.dataTransfer.types.includes('application/x-tern-item')) return;
      e.preventDefault();
      el.classList.add('drop');
    },
    ondragleave: () => el.classList.remove('drop'),
    ondrop: (e) => {
      el.classList.remove('drop');
      const id = e.dataTransfer.getData('application/x-tern-item');
      if (!id) return;
      e.preventDefault();
      if (move(id, item.id)) { touch(); ctx.refresh(); }
    },
  },
  folder ? h('span', { class: 'muted' }, open ? '▾' : '▸') : h('span', { class: `method m-${item.method}` }, item.method.slice(0, 6)),
  h('span', { class: 'label', title: item.name }, item.name),
  more);
  el.style.paddingLeft = `${6 + depth * 14}px`;
  return [el, open ? item.items.map((child) => matches(child) && node(child, depth + 1, ctx)) : null];
}

const matches = (item) => !filter || item.name.toLowerCase().includes(filter)
  || (item.items ? item.items.some(matches) : item.url.toLowerCase().includes(filter));

function historyList(ctx) {
  if (!data.history.length) return h('div', { class: 'empty' }, 'Sent requests appear here.');
  let day = '';
  return data.history.filter((e) => !filter || e.url.toLowerCase().includes(filter)).map((entry) => {
    const date = new Date(entry.time).toLocaleDateString();
    const header = date !== day && h('div', { class: 'muted node' }, (day = date));
    const open = () => ctx.openRequest(structuredClone(entry.request));
    return [header, h('div', {
      class: 'node', tabIndex: 0, title: `${entry.url}\n${new Date(entry.time).toLocaleTimeString()}`,
      onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); },
    },
    h('span', { class: `method m-${entry.method}` }, entry.method.slice(0, 6)),
    h('span', { class: 'label' }, entry.url),
    h('span', { class: entry.status ? `s${String(entry.status)[0]}` : 'err' }, String(entry.status || 'ERR')))];
  });
}

export function renderSidebar(root, ctx) {
  const view = data.ui.sidebar;
  const tree = h('div', { class: 'tree' });
  const draw = () => {
    const content = view === 'history'
      ? historyList(ctx)
      : data.collections.length
        ? data.collections.filter(matches).map((c) => node(c, 0, ctx))
        : h('div', { class: 'empty' }, 'No collections yet. Create one, or import from Postman.');
    tree.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  };
  const show = (v) => { data.ui.sidebar = v; touch(); renderSidebar(root, ctx); };
  const scroll = root.querySelector('.tree')?.scrollTop;
  root.replaceChildren(
    h('div', { class: 'side-tabs' },
      ['collections', 'history'].map((v) => h('button', { class: view === v ? 'on' : 'ghost', onclick: () => show(v) }, v === 'history' ? 'History' : 'Collections'))),
    h('div', { class: 'side-actions' },
      h('input', { type: 'search', placeholder: 'Filter', value: filter, 'aria-label': 'Filter', oninput: (e) => { filter = e.target.value.toLowerCase(); draw(); } }),
      view === 'history'
        ? h('button', { onclick: async () => { if (await confirmBox('Clear all history?', 'Clear')) { data.history = []; touch(); draw(); } } }, 'Clear')
        : h('button', {
            title: 'New collection',
            onclick: async () => {
              const name = await ask('Collection name', 'My collection');
              if (name) { data.collections.push(newFolder(name)); touch(); draw(); }
            },
          }, '+ New')),
    tree);
  draw();
  if (scroll) tree.scrollTop = scroll;
}
