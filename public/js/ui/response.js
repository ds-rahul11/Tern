import { prettyJson } from '../lib/json.js';
import { copyText, download, h } from './dom.js';

const HIGHLIGHT_LIMIT = 500_000;
const DISPLAY_LIMIT = 2_000_000;
let tab = 'Body';
let mode = 'Pretty';

export const headerValue = (res, name) => res.headers.find(([k]) => k.toLowerCase() === name)?.[1] || '';

export function decodeBody(res) {
  const bytes = Uint8Array.from(atob(res.body), (c) => c.charCodeAt(0));
  const charset = /charset=["']?([\w-]+)/i.exec(headerValue(res, 'content-type'))?.[1] || 'utf-8';
  let text;
  try { text = new TextDecoder(charset).decode(bytes); } catch { text = new TextDecoder().decode(bytes); }
  return { bytes, text };
}

const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const ms = (n) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`);

function highlight(json) {
  const out = [];
  let last = 0;
  for (const m of json.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g)) {
    out.push(json.slice(last, m.index));
    const cls = m[1] ? (m[2] ? 'j-key' : 'j-str') : /^[-\d]/.test(m[0]) ? 'j-num' : 'j-lit';
    out.push(h('span', { class: cls }, m[1] || m[0]));
    if (m[2]) out.push(m[2]);
    last = m.index + m[0].length;
  }
  out.push(json.slice(last));
  return out;
}

const table = (head, rows) => h('table', {},
  h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, c)))),
  h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c))))));

function bodyView(res) {
  const { bytes, text } = res.decoded ??= decodeBody(res);
  const type = headerValue(res, 'content-type').split(';')[0].trim().toLowerCase();
  const isImage = type.startsWith('image/');
  const isHtml = type.includes('html');
  const binary = !isImage && bytes.subarray(0, 4096).includes(0) && !/charset=utf-(16|32)/i.test(headerValue(res, 'content-type'));
  let pretty = null;
  if (text.length <= DISPLAY_LIMIT && !isImage && !binary) {
    try { pretty = prettyJson(text); } catch {}
  }
  const modes = isImage ? ['Preview'] : [...(binary ? [] : ['Pretty', 'Raw']), ...(isHtml ? ['Preview'] : [])];
  let view = modes.includes(mode) ? mode : modes[0];

  const content = h('div', { class: 'grow', style: 'display:flex;flex-direction:column;gap:8px' });
  function draw() {
    if (!bytes.length) return content.replaceChildren(h('div', { class: 'muted' }, 'The response has no body.'));
    if (binary) return content.replaceChildren(h('div', { class: 'muted' }, `Binary content (${type || 'unknown type'}). Use Download to save it.`));
    if (view === 'Preview' && isImage) {
      return content.replaceChildren(h('img', { class: 'preview', alt: 'Response image', src: `data:${type};base64,${res.body}` }));
    }
    if (view === 'Preview') {
      // Sandboxed: no scripts, and the page's security policy blocks remote resources.
      const frame = h('iframe', { class: 'preview grow', title: 'HTML preview', style: 'flex:1;min-height:200px' });
      frame.setAttribute('sandbox', '');
      frame.srcdoc = text;
      return content.replaceChildren(frame);
    }
    const source = view === 'Pretty' && pretty !== null ? pretty : text;
    const shown = source.slice(0, DISPLAY_LIMIT);
    const colour = view === 'Pretty' && pretty !== null && shown.length <= HIGHLIGHT_LIMIT;
    content.replaceChildren(
      h('pre', { class: 'code' }, colour ? highlight(shown) : shown),
      ...(source.length > DISPLAY_LIMIT ? [h('div', { class: 'note' }, 'Only the first part is shown. Download the file to see all of it.')] : []));
  }

  const buttons = h('div', { class: 'line' });
  const drawButtons = () => buttons.replaceChildren(
    ...modes.map((m) => h('button', { class: `ghost${m === view ? ' on' : ''}`, onclick: () => { view = mode = m; drawButtons(); draw(); } }, m)),
    h('span', { class: 'spacer' }),
    ...(binary || isImage ? [] : [h('button', { onclick: () => copyText(view === 'Pretty' && pretty !== null ? pretty : text) }, 'Copy')]),
    h('button', { onclick: () => download(fileName(res, type), bytes, type || 'application/octet-stream') }, 'Download'));
  drawButtons();
  draw();
  return [buttons, content];
}

function fileName(res, type) {
  const fromHeader = /filename="?([^";]+)"?/i.exec(headerValue(res, 'content-disposition'))?.[1];
  if (fromHeader) return fromHeader;
  const last = new URL(res.url).pathname.split('/').pop() || 'response';
  const ext = { 'application/json': 'json', 'text/html': 'html', 'text/plain': 'txt', 'application/xml': 'xml' }[type];
  return last.includes('.') || !ext ? last : `${last}.${ext}`;
}

const PANES = {
  Body: bodyView,
  Headers: (res) => [table(['Name', 'Value'], res.headers)],
  Cookies: (res) => (res.cookies.length
    ? [table(['Name', 'Value', 'Domain', 'Path', 'Expires', 'Flags'], res.cookies.map((c) => [
        c.name, c.value, c.domain || '', c.path || '', c.expires || (c['max-age'] ? `${c['max-age']} s` : 'Session'),
        [c.secure && 'Secure', c.httpOnly && 'HttpOnly', c.samesite && `SameSite=${c.samesite}`].filter(Boolean).join(', ')]))]
    : [h('div', { class: 'muted' }, 'No cookies were set.')]),
  Timing(res) {
    const t = res.timing;
    const steps = [];
    let at = 0;
    for (const [label, mark] of [['DNS lookup', 'dns'], ['TCP connect', 'connect'], ['TLS handshake', 'tls'], ['Waiting (first byte)', 'firstByte'], ['Download', 'total']]) {
      if (t[mark] === undefined) continue;
      steps.push({ label, from: at, took: Math.max(0, t[mark] - at) });
      at = t[mark];
    }
    const total = at || 1;
    return [
      table(['Step', 'Time', ''], steps.map((s) => {
        const bar = h('div', { class: 'bar' });
        bar.style.marginLeft = `${(s.from / total) * 100}%`;
        bar.style.width = `${(s.took / total) * 100}%`;
        const box = h('div', {}, bar);
        box.style.width = '240px';
        return [s.label, ms(s.took), box];
      })),
      res.redirects.length > 0 && h('div', {}, `Total including redirects: ${ms(t.elapsed)}`),
      res.redirects.length > 0 && table(['Status', 'Method', 'From', 'To'], res.redirects.map((r) => [r.status, r.method, r.url, r.location])),
    ];
  },
  Request: (res) => [
    h('div', { class: 'mono' }, `${res.request.method} ${res.request.url}`),
    table(['Header sent', 'Value'], res.request.headers),
  ],
};

export function renderResponse(root, state) {
  if (!state) return root.replaceChildren(h('div', { class: 'empty' }, 'Send a request to see the response.'));
  if (state.busy) return root.replaceChildren(h('div', { class: 'empty' }, 'Sending…'));
  const notes = (state.notes || []).map((n) => h('div', { class: `note${n.bad ? ' bad' : ''}` }, n.text));
  const res = state.response;
  if (!res || res.error) {
    return root.replaceChildren(h('div', { class: 'pane' },
      h('div', { class: 'status err' }, 'Request failed'),
      h('div', { class: 'note bad' }, res?.error || state.error),
      res?.redirects?.length > 0 && table(['Status', 'From', 'To'], res.redirects.map((r) => [r.status, r.url, r.location])),
      notes));
  }
  const pane = h('div', { class: 'pane' });
  const tabs = h('div', { class: 'subtabs', role: 'tablist' });
  const names = Object.keys(PANES);
  const count = { Headers: res.headers.length, Cookies: res.cookies.length };
  const draw = () => {
    tabs.replaceChildren(...names.map((name) => h('button', {
      class: `ghost${name === tab ? ' on' : ''}`, role: 'tab', onclick: () => { tab = name; draw(); },
    }, name, h('span', { class: 'count' }, String(count[name] || '')))));
    pane.replaceChildren(...notes, ...[PANES[tab](res)].flat().filter(Boolean));
  };
  root.replaceChildren(
    h('div', { class: 'status-line' },
      h('span', { class: `status s${String(res.status)[0]}` }, `${res.status} ${res.statusText}`),
      h('span', { class: 'muted' }, ms(res.timing.elapsed)),
      h('span', { class: 'muted', title: `${size(res.wireSize)} on the wire` }, size(res.size)),
      res.redirects.length > 0 && h('span', { class: 'muted' }, `${res.redirects.length} redirect${res.redirects.length > 1 ? 's' : ''}`)),
    tabs, pane);
  draw();
}

