import { uid, newFolder } from '../lib/model.js';
import { toCurl } from '../lib/curl.js';
import { exportEnvironment } from '../lib/postman.js';
import { data, touch, findItem, currentVars } from '../store.js';
import { confirmBox, copyText, dialog, download, h, select } from './dom.js';
import { kvTable } from './editor.js';

export function environmentsDialog(onclose) {
  let selected = data.activeEnv || data.environments[0]?.id;
  const list = h('div', { class: 'env-list' });
  const detail = h('div', { class: 'env-detail' });

  function draw() {
    const env = data.environments.find((e) => e.id === selected);
    list.replaceChildren(
      ...data.environments.map((e) => h('button', { class: e.id === selected ? 'on' : 'ghost', onclick: () => { selected = e.id; draw(); } }, e.name)),
      h('button', {
        onclick: () => {
          const e = { id: uid(), name: `Environment ${data.environments.length + 1}`, variables: [] };
          data.environments.push(e);
          data.activeEnv ||= e.id;
          selected = e.id;
          touch();
          draw();
        },
      }, '+ New environment'));
    if (!env) return detail.replaceChildren(h('div', { class: 'empty' }, 'Create an environment to define {{variables}}.'));
    detail.replaceChildren(
      h('input', { type: 'text', value: env.name, 'aria-label': 'Environment name', oninput: (e) => { env.name = e.target.value; touch(); list.querySelector('.on').textContent = env.name; } }),
      kvTable(env.variables, touch, {
        keyLabel: 'Variable',
        valueCell: (item, edit) => h('input', {
          type: item.secret ? 'password' : 'text', class: 'mono', value: item.value, placeholder: 'Value', 'aria-label': 'Value',
          oninput: (e) => { item.value = e.target.value; edit(); },
        }),
        extraCell: (item, edit) => h('label', { class: 'line', title: 'Secret values are masked and never exported' },
          h('input', {
            type: 'checkbox', checked: !!item.secret,
            onchange: (e) => {
              item.secret = e.target.checked;
              e.target.closest('.kv-row').querySelector('input[aria-label="Value"]').type = item.secret ? 'password' : 'text';
              edit();
            },
          }), 'secret'),
      }),
      h('div', { class: 'line' },
        h('button', { onclick: () => download(`${env.name}.postman_environment.json`, JSON.stringify(exportEnvironment(env), null, 2)) }, 'Export'),
        h('button', {
          onclick: () => {
            const copy = { id: uid(), name: `${env.name} copy`, variables: env.variables.map((v) => ({ ...v })) };
            data.environments.push(copy);
            selected = copy.id;
            touch();
            draw();
          },
        }, 'Duplicate'),
        h('button', {
          onclick: async () => {
            if (!(await confirmBox(`Delete environment "${env.name}"?`))) return;
            data.environments = data.environments.filter((e) => e !== env);
            if (data.activeEnv === env.id) data.activeEnv = null;
            selected = data.environments[0]?.id;
            touch();
            draw();
          },
        }, 'Delete')));
  }
  draw();
  const d = dialog('Environments', h('div', { class: 'env-layout' }, list, detail),
    [h('button', { class: 'primary', onclick: () => d.close() }, 'Done')], { className: 'wide', onclose });
}

export function curlDialog(request) {
  let hideSecrets = true;
  let shell = navigator.userAgent.includes('Windows') ? 'powershell' : 'bash';
  const output = h('textarea', { readOnly: true, 'aria-label': 'cURL command' });
  const note = h('div', { class: 'muted' });
  function draw() {
    const { command, secrets, missing } = toCurl(request, currentVars(), { hideSecrets, shell });
    output.value = command;
    note.textContent = [
      secrets.length && `Set these shell variables before running: ${secrets.join(', ')}`,
      missing.length && `Undefined variables left as they are: ${missing.join(', ')}`,
      shell === 'powershell' && 'For PowerShell 7.3 or newer.',
    ].filter(Boolean).join(' · ');
  }
  draw();
  const d = dialog('Copy as cURL', h('div', { class: 'pane', style: 'padding:0' },
    h('div', { class: 'line' },
      select([['bash', 'bash / zsh'], ['powershell', 'PowerShell']], shell, (v) => { shell = v; draw(); }, { 'aria-label': 'Shell' }),
      h('label', { class: 'line' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { hideSecrets = e.target.checked; draw(); } }), 'secrets hidden')),
    output, note),
  [h('button', { onclick: () => d.close() }, 'Close'), h('button', { class: 'primary', onclick: () => copyText(output.value) }, 'Copy')]);
}

export function importDialog(importText, importFiles) {
  const area = h('textarea', { placeholder: 'Paste a cURL command, a Postman collection (v2.1) or a Postman environment', 'aria-label': 'Text to import' });
  const file = h('input', {
    type: 'file', multiple: true, accept: '.json,.txt,.sh,.curl', 'aria-label': 'Files to import',
    onchange: async () => { await importFiles(file.files); d.close(); },
  });
  const d = dialog('Import', h('div', { class: 'pane', style: 'padding:0' }, area, file,
    h('div', { class: 'muted' }, 'You can also drop files anywhere on the window.')), [
    h('button', { onclick: () => d.close() }, 'Cancel'),
    h('button', { class: 'primary', onclick: () => { if (importText(area.value)) d.close(); } }, 'Import'),
  ]);
}

/** Ask where to save a new request. Resolves to a folder, or null. */
export function saveDialog(request) {
  return new Promise((resolve) => {
    let result = null;
    const folders = [];
    (function walk(items, prefix) {
      for (const i of items) {
        if (i.type !== 'folder') continue;
        folders.push([i.id, prefix + i.name]);
        walk(i.items, `${prefix}${i.name} / `);
      }
    })(data.collections, '');
    let target = folders[0]?.[0] || '';
    const name = h('input', { type: 'text', value: request.name, 'aria-label': 'Request name' });
    const collection = h('input', { type: 'text', value: 'My collection', 'aria-label': 'New collection name' });
    const collectionRow = [h('label', {}, 'Collection name'), collection];
    const toggle = () => collectionRow.forEach((el) => (el.hidden = target !== ''));
    const form = h('form', {
      class: 'form',
      onsubmit: (e) => {
        e.preventDefault();
        if (target) result = findItem(target).item;
        else {
          result = newFolder(collection.value.trim() || 'My collection');
          data.collections.push(result);
        }
        request.name = name.value.trim() || request.name;
        d.close();
      },
    },
    h('label', {}, 'Name'), name,
    h('label', {}, 'Save in'), select([...folders, ['', '+ New collection']], target, (v) => { target = v; toggle(); }, { 'aria-label': 'Save in' }),
    collectionRow);
    toggle();
    const d = dialog('Save request', form, [
      h('button', { onclick: () => d.close() }, 'Cancel'),
      h('button', { class: 'primary', onclick: () => form.requestSubmit() }, 'Save'),
    ], { onclose: () => resolve(result) });
    name.select();
  });
}

export function palette(commands) {
  const input = h('input', { type: 'text', placeholder: 'Search saved requests and commands', 'aria-label': 'Search' });
  const list = h('ul', { role: 'listbox' });
  let shown = [];
  let index = 0;
  const run = (c) => { d.close(); c.run(); };
  const mark = () => [...list.children].forEach((li, i) => {
    li.classList.toggle('on', i === index);
    if (i === index) li.scrollIntoView({ block: 'nearest' });
  });
  function draw() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = commands.filter((c) => words.every((w) => `${c.method || ''} ${c.label} ${c.hint || ''}`.toLowerCase().includes(w))).slice(0, 100);
    index = 0;
    list.replaceChildren(...shown.map((c) => h('li', { role: 'option', onclick: () => run(c) },
      c.method && h('span', { class: `method m-${c.method}` }, c.method),
      h('span', {}, c.label), h('span', { class: 'spacer' }), h('span', { class: 'muted' }, c.hint || ''))));
    mark();
  }
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && shown.length) { e.preventDefault(); index = (index + step + shown.length) % shown.length; mark(); }
    else if (e.key === 'Enter' && shown[index]) { e.preventDefault(); run(shown[index]); }
  });
  const d = dialog('', [input, list], [], { className: 'palette' });
  draw();
  input.focus();
}

