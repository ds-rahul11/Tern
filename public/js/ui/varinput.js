import { VAR_PATTERN } from '../lib/vars.js';
import { h } from './dom.js';

let vars = () => new Map();
export const setVarSource = (fn) => (vars = fn);

let popup = null;
function closeSuggest() {
  popup?.el.remove();
  popup = null;
}

/** A text field or textarea that colours {{variables}} and suggests them after "{{". */
export function varInput({ value = '', oninput, placeholder, label, multiline, secret, className = '', onpaste, onkeydown }) {
  const input = h(multiline ? 'textarea' : 'input', {
    ...(!multiline && { type: 'text' }), value, placeholder, spellcheck: false, autocomplete: 'off',
    'aria-label': label || placeholder,
  });
  const layer = h('div', { class: 'hl', 'aria-hidden': 'true' });
  const wrap = h('div', { class: `vf ${multiline ? 'multi' : ''} ${className}` }, layer, input);

  function paint() {
    const text = input.value;
    const hasVar = text.includes('{{');
    if (secret) input.type = hasVar ? 'text' : 'password';
    wrap.classList.toggle('overlay', hasVar);
    if (!hasVar) return layer.replaceChildren();
    const known = vars();
    const nodes = [];
    let last = 0;
    for (const m of text.matchAll(VAR_PATTERN)) {
      nodes.push(text.slice(last, m.index));
      nodes.push(h('span', { class: known.has(m[1].trim()) ? 'var' : 'var missing' }, m[0]));
      last = m.index + m[0].length;
    }
    nodes.push(text.slice(last) + (multiline ? '\n' : ''));
    layer.replaceChildren(...nodes);
    sync();
  }
  const sync = () => {
    layer.scrollTop = input.scrollTop;
    layer.scrollLeft = input.scrollLeft;
  };

  function changed() {
    paint();
    oninput?.(input.value);
  }

  function accept(name) {
    const caret = input.selectionStart;
    const start = input.value.lastIndexOf('{{', caret - 1) + 2;
    const after = input.value.slice(caret).replace(/^\}\}/, '');
    input.value = `${input.value.slice(0, start)}${name}}}${after}`;
    input.setSelectionRange(start + name.length + 2, start + name.length + 2);
    closeSuggest();
    input.focus();
    changed();
  }

  function suggest() {
    closeSuggest();
    const m = /\{\{([^{}]*)$/.exec(input.value.slice(0, input.selectionStart));
    if (!m) return;
    const typed = m[1].trim().toLowerCase();
    const matches = [...vars()].filter(([n]) => n.toLowerCase().includes(typed)).slice(0, 50);
    if (!matches.length) return;
    const items = matches.map(([name, v]) => h('div', {
      role: 'option',
      onmousedown: (e) => { e.preventDefault(); accept(name); },
    }, h('span', {}, name), h('small', {}, v.secret ? '••••' : v.value)));
    const el = h('div', { class: 'suggest', role: 'listbox' }, items);
    (input.closest('dialog') || document.body).append(el);
    const r = input.getBoundingClientRect();
    el.style.left = `${Math.min(r.left, innerWidth - el.offsetWidth - 8)}px`;
    el.style.top = `${r.bottom + el.offsetHeight > innerHeight ? Math.max(4, r.top - el.offsetHeight) : r.bottom + 2}px`;
    popup = { el, items, names: matches.map(([n]) => n), index: 0, input };
    items[0].classList.add('on');
  }

  input.addEventListener('input', () => { changed(); suggest(); });
  input.addEventListener('scroll', sync);
  input.addEventListener('keyup', sync);
  input.addEventListener('select', sync);
  input.addEventListener('blur', closeSuggest);
  input.addEventListener('keydown', (e) => {
    if (popup?.input === input && !e.metaKey && !e.ctrlKey) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move) {
        popup.items[popup.index].classList.remove('on');
        popup.index = (popup.index + move + popup.items.length) % popup.items.length;
        popup.items[popup.index].classList.add('on');
        popup.items[popup.index].scrollIntoView({ block: 'nearest' });
        return e.preventDefault();
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return accept(popup.names[popup.index]); }
      if (e.key === 'Escape') { e.preventDefault(); return closeSuggest(); }
    }
    onkeydown?.(e);
  });
  if (onpaste) input.addEventListener('paste', onpaste);
  paint();
  wrap.input = input;
  wrap.setValue = (v) => { input.value = v; paint(); };
  return wrap;
}
