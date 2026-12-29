/** h('div', {class: 'x', onclick}, child, ...) — text is always inserted as text, never HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export function select(options, value, onchange, props = {}) {
  const el = h('select', { ...props, onchange: (e) => onchange(e.target.value) },
    options.map((o) => {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      return h('option', { value: v }, label);
    }));
  el.value = value;
  return el;
}

export function toast(message, bad = false) {
  const el = h('div', { class: `toast${bad ? ' bad' : ''}` }, message);
  // An open modal dialog covers the page, so show the message inside it.
  const host = document.querySelector('dialog[open]');
  if (host) host.append(el);
  else document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 4000);
}

export function dialog(title, body, buttons = [], { className = '', onclose } = {}) {
  const el = h('dialog', { class: className },
    title && h('h2', {}, title), body,
    buttons.length > 0 && h('div', { class: 'buttons' }, buttons));
  el.addEventListener('close', () => { el.remove(); onclose?.(); });
  el.addEventListener('mousedown', (e) => { if (e.target === el) el.close(); }); // click on backdrop
  document.body.append(el);
  el.showModal();
  return el;
}

export function ask(title, value = '') {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { type: 'text', value, 'aria-label': title });
    const form = h('form', {
      onsubmit: (e) => { e.preventDefault(); result = input.value.trim() || null; d.close(); },
    }, input);
    input.style.width = '100%';
    const d = dialog(title, form, [
      h('button', { onclick: () => d.close() }, 'Cancel'),
      h('button', { class: 'primary', onclick: () => form.requestSubmit() }, 'OK'),
    ], { onclose: () => resolve(result) });
    input.select();
  });
}

export function confirmBox(message, action = 'Delete') {
  return new Promise((resolve) => {
    let ok = false;
    const d = dialog(message, null, [
      h('button', { onclick: () => d.close() }, 'Cancel'),
      h('button', { class: 'primary', onclick: () => { ok = true; d.close(); } }, action),
    ], { onclose: () => resolve(ok) });
  });
}

export function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const el = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map(([label, run]) =>
    h('button', { role: 'menuitem', onclick: () => { close(); run(); } }, label)));
  const close = () => {
    el.remove();
    removeEventListener('mousedown', outside, true);
    removeEventListener('keydown', escape, true);
  };
  const outside = (e) => { if (!el.contains(e.target)) close(); };
  const escape = (e) => { if (e.key === 'Escape') close(); };
  addEventListener('mousedown', outside, true);
  addEventListener('keydown', escape, true);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${r.bottom + el.offsetHeight > innerHeight ? Math.max(4, r.top - el.offsetHeight) : r.bottom}px`;
  el.querySelector('button')?.focus();
}

export function download(name, content, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name.replace(/[\\/:*?"<>|]+/g, '_') }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('The browser blocked the clipboard', true);
  }
}
