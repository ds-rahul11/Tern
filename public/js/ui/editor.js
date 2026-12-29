import { METHODS, row } from '../lib/model.js';
import { paramsFromUrl, urlFromParams } from '../lib/request.js';
import { looksLikeCurl } from '../lib/curl.js';
import { api } from '../store.js';
import { h, select, toast } from './dom.js';
import { varInput } from './varinput.js';

const TABS = ['Params', 'Headers', 'Body', 'Auth', 'Extract', 'Settings'];
let current = 'Params';

/**
 * Editable rows with an empty row at the end. `extra(item)` adds controls;
 * `onchange` fires after every edit.
 */
export function kvTable(rows, onchange, { keyLabel = 'Name', valueCell, extraCell } = {}) {
  const table = h('div', { class: 'kv' });
  function addRow(item, ghost = false) {
    const promote = () => {
      if (!ghost) return;
      ghost = false;
      rows.push(item);
      check.disabled = remove.disabled = false;
      addRow(row(), true);
    };
    const edit = () => { promote(); onchange(); };
    const check = h('input', {
      type: 'checkbox', checked: item.enabled !== false, disabled: ghost, 'aria-label': 'Enabled',
      onchange: (e) => { item.enabled = e.target.checked; onchange(); },
    });
    const remove = h('button', {
      class: 'ghost icon', title: 'Remove', disabled: ghost,
      onclick: () => { rows.splice(rows.indexOf(item), 1); line.remove(); onchange(); },
    }, '×');
    const line = h('div', { class: 'kv-row' },
      check,
      varInput({ value: item.key, placeholder: keyLabel, oninput: (v) => { item.key = v; delete item.bare; edit(); } }),
      valueCell ? valueCell(item, edit) : varInput({ value: item.value, placeholder: 'Value', oninput: (v) => { item.value = v; edit(); } }),
      extraCell?.(item, edit),
      remove);
    table.append(line);
  }
  rows.forEach((r) => addRow(r));
  addRow(row(), true);
  return table;
}

async function upload(file) {
  const { id, size } = await api('/api/files', { method: 'POST', raw: file });
  return { id, size, name: file.name, type: file.type };
}

function filePicker(value, onpick) {
  const input = h('input', {
    type: 'file', 'aria-label': 'File',
    onchange: async () => {
      if (!input.files[0]) return;
      try {
        const file = await upload(input.files[0]);
        label.textContent = describe(file);
        onpick(file);
      } catch (e) { toast(`Upload failed: ${e.message}`, true); }
    },
  });
  const describe = (f) => (f ? `${f.name} (${f.size.toLocaleString()} bytes)` : 'No file chosen');
  const label = h('span', { class: 'muted' }, describe(value));
  input.style.width = '110px';
  return h('div', { class: 'line vf-file' }, input, label);
}

const PANES = {
  Params(req, { changed, urlField }) {
    return [kvTable(req.params, () => {
      req.url = urlFromParams(req.url, req.params);
      urlField.setValue(req.url);
      changed();
    }, { keyLabel: 'Query parameter' })];
  },

  Headers(req, { changed }) {
    return [
      kvTable(req.headers, changed, { keyLabel: 'Header' }),
      h('div', { class: 'muted' }, 'Host, Content-Type, Content-Length, User-Agent and Accept are added for you unless you set them.'),
    ];
  },

  Body(req, { changed, redraw }) {
    const b = req.body;
    const types = [['none', 'None'], ['json', 'JSON'], ['text', 'Text'], ['xml', 'XML'],
      ['urlencoded', 'Form (URL encoded)'], ['multipart', 'Multipart'], ['file', 'File']];
    const picker = select(types, b.type, (v) => { b.type = v; changed(); redraw(); }, { 'aria-label': 'Body type' });
    const bar = h('div', { class: 'line' }, picker);
    let content = h('div', { class: 'muted' }, 'This request has no body.');
    if (['json', 'text', 'xml'].includes(b.type)) {
      const field = varInput({
        value: b[b.type], multiline: true, className: 'grow', label: 'Body',
        oninput: (v) => { b[b.type] = v; changed(); },
        onkeydown: (e) => {
          if (e.key !== 'Tab' || e.shiftKey) return;
          e.preventDefault();
          document.execCommand('insertText', false, '  ');
        },
      });
      if (b.type === 'json') {
        bar.append(h('button', {
          onclick: () => {
            // Variables may stand where a value goes, so format around placeholders.
            const held = [];
            const masked = b.json.replace(/"(?:[^"\\]|\\.)*"|\{\{[^{}]*\}\}/g,
              (m) => (m.startsWith('{') ? `"__tern${held.push(m) - 1}__"` : m));
            try {
              b.json = JSON.stringify(JSON.parse(masked), null, 2).replace(/"__tern(\d+)__"/g, (_, i) => held[i]);
              field.setValue(b.json);
              changed();
            } catch (e) { toast(`Not valid JSON: ${e.message}`, true); }
          },
        }, 'Format'));
      }
      content = field;
    } else if (b.type === 'urlencoded') {
      content = kvTable(b.urlencoded, changed, { keyLabel: 'Field' });
    } else if (b.type === 'multipart') {
      content = kvTable(b.multipart, changed, {
        keyLabel: 'Field',
        valueCell: (item, edit) => (item.kind === 'file'
          ? h('div', { class: 'vf' }, filePicker(item.file, (f) => { item.file = f; edit(); }))
          : varInput({ value: item.value, placeholder: 'Value', oninput: (v) => { item.value = v; edit(); } })),
        extraCell: (item, edit) => select([['text', 'Text'], ['file', 'File']], item.kind || 'text',
          (v) => { item.kind = v; edit(); redraw(); }, { 'aria-label': 'Field type' }),
      });
    } else if (b.type === 'file') {
      content = filePicker(b.file, (f) => { b.file = f; changed(); });
    }
    return [bar, content];
  },

  Auth(req, { changed, redraw }) {
    const a = req.auth;
    const field = (label, key, secret) => [h('label', {}, label),
      varInput({ value: a[key], label, secret, oninput: (v) => { a[key] = v; changed(); } })];
    const form = h('div', { class: 'form' },
      h('label', {}, 'Type'),
      select([['none', 'No auth'], ['basic', 'Basic'], ['bearer', 'Bearer token'], ['apikey', 'API key']], a.type,
        (v) => { a.type = v; changed(); redraw(); }, { 'aria-label': 'Auth type' }),
      a.type === 'basic' && [field('Username', 'username'), field('Password', 'password', true)],
      a.type === 'bearer' && field('Token', 'token', true),
      a.type === 'apikey' && [field('Key', 'key'), field('Value', 'value', true), h('label', {}, 'Add to'),
        select([['header', 'Header'], ['query', 'Query string']], a.in, (v) => { a.in = v; changed(); }, { 'aria-label': 'Add to' })]);
    return [form];
  },

  Extract(req, { changed, redraw }) {
    const sources = [['json', 'JSON path'], ['header', 'Header'], ['cookie', 'Cookie'], ['status', 'Status']];
    const hints = { json: '$.data.token', header: 'x-request-id', cookie: 'session' };
    return [
      h('div', { class: 'muted' }, 'After each response, save values into the active environment and use them as {{name}}.'),
      h('div', { class: 'kv' }, req.extract.map((rule, i) => h('div', { class: 'kv-row' },
        h('input', { type: 'checkbox', checked: rule.enabled !== false, 'aria-label': 'Enabled', onchange: (e) => { rule.enabled = e.target.checked; changed(); } }),
        select(sources, rule.source, (v) => { rule.source = v; changed(); redraw(); }, { 'aria-label': 'Source' }),
        rule.source === 'status'
          ? h('span', { class: 'vf' })
          : h('input', { type: 'text', class: 'mono', value: rule.path, placeholder: hints[rule.source], 'aria-label': 'Path or name', oninput: (e) => { rule.path = e.target.value; changed(); } }),
        h('span', {}, '→'),
        h('input', { type: 'text', class: 'mono', value: rule.variable, placeholder: 'variable name', 'aria-label': 'Variable', oninput: (e) => { rule.variable = e.target.value; changed(); } }),
        h('button', { class: 'ghost icon', title: 'Remove', onclick: () => { req.extract.splice(i, 1); changed(); redraw(); } }, '×')))),
      h('div', {}, h('button', {
        onclick: () => { req.extract.push({ enabled: true, source: 'json', path: '', variable: '' }); changed(); redraw(); },
      }, 'Add rule')),
    ];
  },

  Settings(req, { changed }) {
    const s = req.settings;
    const number = (key, label) => [h('label', {}, label), h('input', {
      type: 'number', min: 0, value: s[key], 'aria-label': label,
      oninput: (e) => { if (e.target.value !== '') { s[key] = Math.max(0, Number(e.target.value)); changed(); } },
    })];
    return [h('div', { class: 'form' },
      number('timeout', 'Timeout (s)'),
      number('maxRedirects', 'Redirect limit'),
      h('label', {}, 'TLS'),
      h('label', { class: 'line' }, h('input', {
        type: 'checkbox', checked: s.verifyTls, onchange: (e) => { s.verifyTls = e.target.checked; changed(); },
      }), 'Verify TLS certificates')),
    h('div', { class: 'muted' }, 'A timeout of 0 waits forever. A redirect limit of 0 does not follow redirects.')];
  },
};

function badge(req, name) {
  const n = (rows) => rows.filter((r) => r.enabled !== false && (r.key || r.variable)).length;
  if (name === 'Params') return n(req.params) || '';
  if (name === 'Headers') return n(req.headers) || '';
  if (name === 'Extract') return n(req.extract) || '';
  if (name === 'Body') return req.body.type === 'none' ? '' : '•';
  if (name === 'Auth') return req.auth.type === 'none' ? '' : '•';
  return '';
}

export function renderEditor(root, tab, ctx) {
  if (!tab) return root.replaceChildren(h('div', { class: 'empty' }, 'No open requests. Press + to start one.'));
  const req = tab.request;

  const tabs = h('div', { class: 'subtabs', role: 'tablist' });
  const pane = h('div', { class: 'pane' });
  const drawTabs = () => tabs.replaceChildren(...TABS.map((name) => h('button', {
    class: `ghost${name === current ? ' on' : ''}`, role: 'tab',
    onclick: () => { current = name; drawTabs(); drawPane(); },
  }, name, h('span', { class: 'count' }, String(badge(req, name))))));
  const changed = () => {
    ctx.changed();
    for (const [i, el] of [...tabs.children].entries()) el.lastChild.textContent = badge(req, TABS[i]);
  };
  const drawPane = () => pane.replaceChildren(...PANES[current](req, { changed, redraw: drawPane, urlField }));

  const urlField = varInput({
    value: req.url, placeholder: 'https://api.example.com/path — or paste a cURL command', label: 'URL', className: 'url',
    oninput: (v) => {
      req.url = v;
      req.params = paramsFromUrl(v, req.params);
      if (current === 'Params') drawPane();
      changed();
    },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); ctx.send(); } },
    onpaste: (e) => {
      const text = e.clipboardData.getData('text');
      if (!looksLikeCurl(text)) return;
      e.preventDefault();
      ctx.importCurl(text);
    },
  });

  const methods = METHODS.includes(req.method) ? METHODS : [...METHODS, req.method];
  root.replaceChildren(
    h('div', { class: 'name-row' },
      h('input', { type: 'text', value: req.name, 'aria-label': 'Request name', oninput: (e) => { req.name = e.target.value; ctx.changed(); } }),
      h('button', { onclick: ctx.save, title: 'Ctrl/⌘ S' }, 'Save'),
      h('button', { onclick: ctx.copyCurl }, 'Copy cURL')),
    h('div', { class: 'url-row' },
      select(methods, req.method, (v) => { req.method = v; ctx.changed(); }, { 'aria-label': 'Method' }),
      urlField,
      h('button', { class: 'primary', id: 'btn-send', onclick: ctx.send, title: 'Ctrl/⌘ Enter' }, ctx.busy ? 'Cancel' : 'Send')),
    tabs, pane);
  drawTabs();
  drawPane();
}
