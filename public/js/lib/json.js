const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\]:,]/g;

/** Re-indent valid JSON without re-serialising values, so big numbers keep every digit. */
export function prettyJson(text) {
  JSON.parse(text); // throws if invalid
  const tokens = text.match(TOKEN) || [];
  let out = '';
  let depth = 0;
  const nl = () => '\n' + '  '.repeat(depth);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '{' || t === '[') {
      const close = t === '{' ? '}' : ']';
      if (tokens[i + 1] === close) { out += t + close; i++; }
      else { depth++; out += t + nl(); }
    } else if (t === '}' || t === ']') { depth--; out += nl() + t; }
    else if (t === ',') out += t + nl();
    else if (t === ':') out += ': ';
    else out += t;
  }
  return out;
}

/** Parse JSON, keeping integers too large for a double as strings. */
export function parsePrecise(text) {
  JSON.parse(text);
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (t) => (/^-?\d{16,}$/.test(t) && !Number.isSafeInteger(Number(t)) ? `"${t}"` : t)));
}

/** Simple JSON path: $.a.b[0]["c d"], a.b.0, items[-1].id */
export function jsonPath(value, path) {
  const steps = [];
  const re = /\[\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(-?\d+))\s*\]|\.?([^.[\]]+)/y;
  const src = path.trim().replace(/^\$\.?/, '');
  while (re.lastIndex < src.length) {
    const m = re.exec(src);
    if (!m) throw new Error(`Invalid path: ${path}`);
    steps.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  }
  for (let step of steps) {
    if (value === null || typeof value !== 'object') return undefined;
    if (Array.isArray(value)) {
      if (step === 'length') { value = value.length; continue; }
      if (/^-\d+$/.test(step)) step = value.length + Number(step);
    }
    value = Object.hasOwn(value, step) ? value[step] : undefined;
  }
  return value;
}
